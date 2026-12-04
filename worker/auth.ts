const encoder = new TextEncoder();

export function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.byteLength !== bBytes.byteLength) {
    let diff = aBytes.byteLength ^ bBytes.byteLength;
    const len = Math.max(1, bBytes.byteLength);
    for (let i = 0; i < len; i++) {
      const av = aBytes.byteLength > 0 ? aBytes[i % aBytes.byteLength]! : 0;
      const bv = bBytes.byteLength > 0 ? bBytes[i % bBytes.byteLength]! : 0;
      diff |= av ^ bv;
    }
    return diff === 0 && false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.byteLength; i++) {
    diff |= aBytes[i]! ^ bBytes[i]!;
  }
  return diff === 0;
}

export function stripHeadlessTokenFromUrl(rawUrl: string | URL): URL {
  const clean = new URL(typeof rawUrl === 'string' ? rawUrl : rawUrl.toString());
  clean.searchParams.delete('headlessToken');
  return clean;
}

export function isHeadlessAuthorized(
  request: Request,
  env: { EVO_HEADLESS_TOKEN?: string },
  parsedUrl?: URL,
): boolean {
  const expected = env.EVO_HEADLESS_TOKEN;
  if (!expected) return false;

  const auth = request.headers.get('Authorization') ?? '';
  if (auth.startsWith('Bearer ')) {
    const bearerToken = auth.slice(7);
    if (constantTimeEqual(bearerToken, expected)) return true;
  }

  const url = parsedUrl ?? new URL(request.url);
  const queryToken = url.searchParams.get('headlessToken');
  if (queryToken !== null && constantTimeEqual(queryToken, expected)) {
    return true;
  }

  return false;
}
