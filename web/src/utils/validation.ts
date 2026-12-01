export function isValidImapHost(host: string): boolean {
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 253) return false;
  if (/[\s\r\n\0/\\:@]/.test(trimmed)) return false;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(trimmed)) {
    return trimmed.split('.').every((part) => Number(part) <= 255);
  }
  return /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+(?:[a-zA-Z]{2,63}|xn--[a-zA-Z0-9-]{2,59})$/.test(
    trimmed,
  );
}

export function parseValidPort(portStr: string, disallowPort25 = false): number | undefined {
  const trimmed = portStr.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return undefined;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return undefined;
  if (disallowPort25 && num === 25) return undefined;
  return num;
}
