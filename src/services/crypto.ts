export function generateSafeId(prefix = 'id'): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

export async function createPinHash(pin: string): Promise<{ pinHash: string; pinSalt: string }> {
  const saltBytes = new Uint8Array(12);
  crypto.getRandomValues(saltBytes);
  const pinSalt = Array.from(saltBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const encoded = new TextEncoder().encode(`${pinSalt}:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const pinHash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return { pinHash, pinSalt };
}

export async function verifyPinHash(pin: string, pinHash: string, pinSalt: string): Promise<boolean> {
  if (!pinHash || !pinSalt) return false;
  const encoded = new TextEncoder().encode(`${pinSalt}:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const computed = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return computed === pinHash;
}
