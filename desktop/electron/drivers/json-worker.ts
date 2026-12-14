import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';

interface PendingCommand {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Persistent stdin/stdout JSON-lines bridge for OS native workers
 * (`win32-worker.ps1` on Windows, `macos-driver` binary on macOS).
 */
export class JsonLineWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private pending = new Map<string, PendingCommand>();

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly name: string,
  ) {}

  async start(): Promise<void> {
    if (this.proc && !this.proc.killed) return;

    this.proc = spawn(this.command, this.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.rl = readline.createInterface({
      input: this.proc.stdout,
      crlfDelay: Infinity,
    });

    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        const id = String(msg.id || '');
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        if (msg.ok) {
          entry.resolve(msg.data ?? {});
        } else {
          entry.reject(new Error(msg.error || `${this.name} command failed`));
        }
      } catch {
        // Ignore non-JSON stdout noise.
      }
    });

    this.proc.stderr.on('data', (chunk) => {
      const msg = chunk.toString('utf8').trim();
      if (msg) {
        console.warn(`[${this.name}] stderr: ${msg}`);
      }
    });

    this.proc.on('exit', (code) => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`${this.name} exited with code ${code}`));
        this.pending.delete(id);
      }
      this.proc = null;
      this.rl?.close();
      this.rl = null;
    });

    await this.request('ping', {}, 15_000);
  }

  async request<T = any>(
    action: string,
    payload: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    if (!this.proc || this.proc.killed) {
      await this.start();
    }
    if (!this.proc) {
      throw new Error(`${this.name} failed to start`);
    }

    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.name} timed out on action "${action}"`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const line = JSON.stringify({ id, action, ...payload }) + '\n';
      this.proc!.stdin.write(line, 'utf8');
    });
  }

  async stop(): Promise<void> {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`${this.name} stopped`));
      this.pending.delete(id);
    }
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    this.rl?.close();
    this.rl = null;
  }
}
