import { clipboard } from 'electron';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Pastes text safely without Vietnamese IME (UniKey/EVKey/Telex) distortion,
 * preserving and restoring the user's previous text clipboard afterwards.
 */
export async function pasteTextWithClipboardRestore(
  text: string,
  sendPasteShortcut: () => Promise<void>,
): Promise<void> {
  const previousText = clipboard.readText();
  const hadText = previousText.length > 0;

  clipboard.writeText(text);
  await sleep(35);

  try {
    await sendPasteShortcut();
    await sleep(160);
  } finally {
    if (clipboard.readText() === text) {
      if (hadText) {
        clipboard.writeText(previousText);
      } else {
        clipboard.clear();
      }
    }
  }
}

/**
 * Decides whether short ASCII/numeric calculator-like input should go via direct
 * keystrokes or clipboard paste (which bypasses IME for general text).
 */
export function resolveTypingMode(
  text: string,
  requestedMode: 'auto' | 'paste' | 'keys' = 'auto',
): 'paste' | 'keys' {
  if (requestedMode === 'paste' || requestedMode === 'keys') {
    return requestedMode;
  }
  if (/^[0-9+\-*/=.]+$/.test(text) && text.length <= 24) {
    return 'keys';
  }
  return 'paste';
}
