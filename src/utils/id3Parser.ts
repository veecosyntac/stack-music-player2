export interface ParsedID3Metadata {
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  year?: string;
  coverBlob?: Blob;
  coverMimeType?: string;
}

const GENERIC_PLACEHOLDERS = new Set([
  'unknown',
  'unknown artist',
  'unknown album',
  'unknown title',
  'artist',
  'various',
  'local audio',
  'untitled',
  'untitled track',
  'n/a',
  'none',
  '-',
  '--',
]);

const DURATION_LIKE_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

/**
 * Returns true if a metadata string is genuinely usable (not empty, duration text, or generic placeholder).
 */
export function isMeaningfulTag(value?: string | null): value is string {
  if (!value) return false;
  const trimmed = value.replace(/\0/g, '').trim();
  if (!trimmed) return false;
  if (DURATION_LIKE_RE.test(trimmed)) return false;
  if (GENERIC_PLACEHOLDERS.has(trimmed.toLowerCase())) return false;
  return true;
}

/**
 * Resolves the best display artist without letting placeholders or duration strings mask real metadata.
 */
export function pickBestArtist(
  ...candidates: Array<string | undefined | null>
): string {
  for (const c of candidates) {
    if (isMeaningfulTag(c)) return c.trim();
  }
  return 'Unknown Artist';
}

function readSyncsafeUint32(view: DataView, offset: number): number {
  return (
    ((view.getUint8(offset) & 0x7f) << 21) |
    ((view.getUint8(offset + 1) & 0x7f) << 14) |
    ((view.getUint8(offset + 2) & 0x7f) << 7) |
    (view.getUint8(offset + 3) & 0x7f)
  );
}

function readUint24(view: DataView, offset: number): number {
  return (
    (view.getUint8(offset) << 16) |
    (view.getUint8(offset + 1) << 8) |
    view.getUint8(offset + 2)
  );
}

function removeUnsynchronization(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    out.push(bytes[i]);
    if (bytes[i] === 0xff && i + 1 < bytes.length && bytes[i + 1] === 0x00) {
      i++;
    }
  }
  return new Uint8Array(out);
}

function decodeTextBytes(bytes: Uint8Array, encoding: number): string {
  if (bytes.length === 0) return '';
  try {
    if (encoding === 0) {
      // ISO-8859-1
      const decoder = new TextDecoder('iso-8859-1');
      return decoder.decode(bytes).replace(/\0+$/g, '').trim();
    }
    if (encoding === 1) {
      // UTF-16 with BOM
      if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(bytes.subarray(2)).replace(/\0+$/g, '').trim();
      }
      if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(bytes.subarray(2)).replace(/\0+$/g, '').trim();
      }
      return new TextDecoder('utf-16le').decode(bytes).replace(/\0+$/g, '').trim();
    }
    if (encoding === 2) {
      // UTF-16BE without BOM
      return new TextDecoder('utf-16be').decode(bytes).replace(/\0+$/g, '').trim();
    }
    // encoding === 3 (or fallback): UTF-8
    return new TextDecoder('utf-8').decode(bytes).replace(/\0+$/g, '').trim();
  } catch {
    let fallback = '';
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] !== 0) fallback += String.fromCharCode(bytes[i]);
    }
    return fallback.trim();
  }
}

function findNullTerminator(bytes: Uint8Array, start: number, isDoubleByte: boolean): number {
  if (!isDoubleByte) {
    for (let i = start; i < bytes.length; i++) {
      if (bytes[i] === 0x00) return i;
    }
    return -1;
  }
  for (let i = start; i + 1 < bytes.length; i += 2) {
    if (bytes[i] === 0x00 && bytes[i + 1] === 0x00) return i;
  }
  return -1;
}

function normalizeImageMime(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (!lower || lower === 'image/jpg' || lower === 'jpg' || lower === 'jpeg') return 'image/jpeg';
  if (lower === 'png') return 'image/png';
  if (lower === 'webp') return 'image/webp';
  if (lower === 'gif') return 'image/gif';
  if (lower.startsWith('image/')) return lower;
  return 'image/jpeg';
}

function extractYear(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const match = trimmed.match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : trimmed.slice(0, 4) || undefined;
}

function parseApicFrame(
  data: Uint8Array,
  isV22: boolean,
): {blob: Blob; mimeType: string; pictureType: number} | null {
  if (data.length < 4) return null;
  const encoding = data[0];
  let cursor = 1;
  let mimeType = 'image/jpeg';

  if (isV22) {
    if (cursor + 3 > data.length) return null;
    const fmt = String.fromCharCode(data[cursor], data[cursor + 1], data[cursor + 2]);
    cursor += 3;
    mimeType = normalizeImageMime(fmt);
  } else {
    const mimeEnd = findNullTerminator(data, cursor, false);
    if (mimeEnd === -1) return null;
    const rawMime = decodeTextBytes(data.subarray(cursor, mimeEnd), 0);
    mimeType = normalizeImageMime(rawMime);
    cursor = mimeEnd + 1;
  }

  if (cursor >= data.length) return null;
  const pictureType = data[cursor];
  cursor += 1;

  const isDoubleByte = encoding === 1 || encoding === 2;
  const descEnd = findNullTerminator(data, cursor, isDoubleByte);
  if (descEnd === -1) return null;
  cursor = descEnd + (isDoubleByte ? 2 : 1);

  if (cursor >= data.length) return null;
  const imageBytes = data.subarray(cursor);
  if (imageBytes.length < 16) return null;

  // Sniff magic bytes if MIME is missing or ambiguous
  if (imageBytes[0] === 0x89 && imageBytes[1] === 0x50 && imageBytes[2] === 0x4e && imageBytes[3] === 0x47) {
    mimeType = 'image/png';
  } else if (imageBytes[0] === 0xff && imageBytes[1] === 0xd8) {
    mimeType = 'image/jpeg';
  } else if (
    imageBytes.length >= 12 &&
    imageBytes[0] === 0x52 && imageBytes[1] === 0x49 && imageBytes[2] === 0x46 && imageBytes[3] === 0x46 &&
    imageBytes[8] === 0x57 && imageBytes[9] === 0x45 && imageBytes[10] === 0x42 && imageBytes[11] === 0x50
  ) {
    mimeType = 'image/webp';
  }

  const copy = new Uint8Array(imageBytes.length);
  copy.set(imageBytes);
  return {
    blob: new Blob([copy], {type: mimeType}),
    mimeType,
    pictureType,
  };
}

function isValidFrameId(id: string, isV22: boolean): boolean {
  if (isV22) return /^[A-Z0-9]{3}$/.test(id);
  return /^[A-Z0-9]{4}$/.test(id);
}

/**
 * Parses ID3v2.2 / v2.3 / v2.4 tags from a local audio File (safe bounds, capped header read).
 */
export async function parseID3FromFile(file: File): Promise<ParsedID3Metadata> {
  try {
    // Peek first 10 bytes to check for ID3 header without loading huge FLAC/WAV files into RAM
    const headerBuf = await file.slice(0, 10).arrayBuffer();
    if (headerBuf.byteLength < 10) return {};

    const headerView = new DataView(headerBuf);
    const id =
      String.fromCharCode(headerView.getUint8(0)) +
      String.fromCharCode(headerView.getUint8(1)) +
      String.fromCharCode(headerView.getUint8(2));

    if (id !== 'ID3') return {};

    const majorVersion = headerView.getUint8(3);
    if (majorVersion < 2 || majorVersion > 4) return {};

    const tagFlags = headerView.getUint8(5);
    const isUnsyncTag = (tagFlags & 0x80) !== 0;
    const hasExtHeader = (tagFlags & 0x40) !== 0;
    const rawTagSize = readSyncsafeUint32(headerView, 6);

    // Cap read to 12 MB so pathological tags never exhaust mobile browser memory
    const maxTagBytes = Math.min(rawTagSize, 12 * 1024 * 1024, Math.max(0, file.size - 10));
    if (maxTagBytes <= 0) return {};

    const tagBuf = await file.slice(10, 10 + maxTagBytes).arrayBuffer();
    let tagBytes: Uint8Array = new Uint8Array(tagBuf);
    if (majorVersion === 3 && isUnsyncTag) {
      tagBytes = removeUnsynchronization(tagBytes);
    }

    const view = new DataView(tagBytes.buffer, tagBytes.byteOffset, tagBytes.byteLength);
    let offset = 0;

    // Skip extended header if present
    if (hasExtHeader && tagBytes.length >= 6) {
      const extSize =
        majorVersion === 4 ? readSyncsafeUint32(view, 0) : view.getUint32(0, false);
      offset = majorVersion === 4 ? extSize : extSize + 4;
      if (offset < 0 || offset >= tagBytes.length) return {};
    }

    const isV22 = majorVersion === 2;
    const frameHeaderLen = isV22 ? 6 : 10;

    const result: ParsedID3Metadata = {};
    let chosenPicPriority = -1; // Prefer Front Cover (type 3) > Other (0) > any

    while (offset + frameHeaderLen <= tagBytes.length) {
      // Padding starts with null byte
      if (tagBytes[offset] === 0x00) break;

      const frameId = isV22
        ? String.fromCharCode(tagBytes[offset], tagBytes[offset + 1], tagBytes[offset + 2])
        : String.fromCharCode(
            tagBytes[offset],
            tagBytes[offset + 1],
            tagBytes[offset + 2],
            tagBytes[offset + 3],
          );

      if (!isValidFrameId(frameId, isV22)) break;

      let frameSize = 0;
      let frameFlagsLow = 0;

      if (isV22) {
        frameSize = readUint24(view, offset + 3);
      } else if (majorVersion === 4) {
        frameSize = readSyncsafeUint32(view, offset + 4);
        frameFlagsLow = tagBytes[offset + 9];
        // Heuristic fallback for non-compliant v2.4 encoders writing raw uint32 frame size
        const nextCheck = offset + frameHeaderLen + frameSize;
        if (nextCheck > tagBytes.length) {
          const altSize = view.getUint32(offset + 4, false);
          if (offset + frameHeaderLen + altSize <= tagBytes.length) {
            frameSize = altSize;
          }
        }
      } else {
        frameSize = view.getUint32(offset + 4, false);
        frameFlagsLow = tagBytes[offset + 9];
      }

      if (frameSize <= 0 || offset + frameHeaderLen + frameSize > tagBytes.length) break;

      let payload = tagBytes.subarray(offset + frameHeaderLen, offset + frameHeaderLen + frameSize);
      offset += frameHeaderLen + frameSize;

      // Skip compressed or encrypted frames safely
      if (majorVersion === 3 && (frameFlagsLow & 0x80 || frameFlagsLow & 0x40)) continue;
      if (majorVersion === 4 && (frameFlagsLow & 0x08 || frameFlagsLow & 0x04)) continue;

      // Handle v2.4 per-frame unsynchronization / data length indicator
      if (majorVersion === 4) {
        if (frameFlagsLow & 0x01 && payload.length >= 4) {
          payload = payload.subarray(4);
        }
        if ((frameFlagsLow & 0x02) || isUnsyncTag) {
          payload = removeUnsynchronization(payload);
        }
      }

      if (payload.length === 0) continue;

      const decodeTextFrame = (): string => {
        if (payload.length < 2) return '';
        const enc = payload[0];
        const decoded = decodeTextBytes(payload.subarray(1), enc);
        // Handle v2.4 null-separated multi-value fields gracefully
        return decoded.replace(/\0+/g, ' / ').trim();
      };

      switch (frameId) {
        case 'TIT2':
        case 'TITL2':
        case 'TT2': {
          const v = decodeTextFrame();
          if (isMeaningfulTag(v) && !result.title) result.title = v;
          break;
        }
        case 'TPE1':
        case 'TP1': {
          const v = decodeTextFrame();
          if (isMeaningfulTag(v) && !result.artist) result.artist = v;
          break;
        }
        case 'TPE2':
        case 'TP2': {
          const v = decodeTextFrame();
          if (isMeaningfulTag(v) && !result.albumArtist) result.albumArtist = v;
          break;
        }
        case 'TALB':
        case 'TAL': {
          const v = decodeTextFrame();
          if (isMeaningfulTag(v) && !result.album) result.album = v;
          break;
        }
        case 'TYER':
        case 'TDRC':
        case 'TYE': {
          const v = extractYear(decodeTextFrame());
          if (v && !result.year) result.year = v;
          break;
        }
        case 'APIC':
        case 'PIC': {
          const pic = parseApicFrame(payload, isV22);
          if (pic) {
            const priority = pic.pictureType === 3 ? 3 : pic.pictureType === 0 ? 2 : 1;
            if (priority > chosenPicPriority) {
              chosenPicPriority = priority;
              result.coverBlob = pic.blob;
              result.coverMimeType = pic.mimeType;
            }
          }
          break;
        }
        default:
          break;
      }
    }

    // Fall back to album artist if lead artist was missing or generic
    if (!isMeaningfulTag(result.artist) && isMeaningfulTag(result.albumArtist)) {
      result.artist = result.albumArtist;
    }

    return result;
  } catch {
    return {};
  }
}
