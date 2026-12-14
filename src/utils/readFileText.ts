/**
 * readFileText.ts — a picked / dropped `File` as text.
 *
 * `Blob.text()` everywhere a player runs the game; the `FileReader` path is for the engines
 * (and the jsdom the unit tests run in) that predate it.
 */
export function readFileText(file: Blob): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsText(file);
  });
}
