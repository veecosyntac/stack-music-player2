// Zero-API offline romanization tables for Cyrillic, Greek, and extended Latin diacritics.

const CYRILLIC_MAP: Record<string, string> = {
  // Russian / common Cyrillic
  А: 'A', а: 'a',
  Б: 'B', б: 'b',
  В: 'V', в: 'v',
  Г: 'G', г: 'g',
  Д: 'D', д: 'd',
  Е: 'E', е: 'e',
  Ё: 'Yo', ё: 'yo',
  Ж: 'Zh', ж: 'zh',
  З: 'Z', з: 'z',
  И: 'I', и: 'i',
  Й: 'Y', й: 'y',
  К: 'K', к: 'k',
  Л: 'L', л: 'l',
  М: 'M', м: 'm',
  Н: 'N', н: 'n',
  О: 'O', о: 'o',
  П: 'P', п: 'p',
  Р: 'R', р: 'r',
  С: 'S', с: 's',
  Т: 'T', т: 't',
  У: 'U', у: 'u',
  Ф: 'F', ф: 'f',
  Х: 'Kh', х: 'kh',
  Ц: 'Ts', ц: 'ts',
  Ч: 'Ch', ч: 'ch',
  Ш: 'Sh', ш: 'sh',
  Щ: 'Shch', щ: 'shch',
  Ъ: '', ъ: '',
  Ы: 'Y', ы: 'y',
  Ь: '', ь: '',
  Э: 'E', э: 'e',
  Ю: 'Yu', ю: 'yu',
  Я: 'Ya', я: 'ya',
  // Ukrainian / Belarusian / South Slavic extensions
  І: 'I', і: 'i',
  Ї: 'Yi', ї: 'yi',
  Є: 'Ye', є: 'ye',
  Ґ: 'G', ґ: 'g',
  Ў: 'U', ў: 'u',
  Ђ: 'Dj', ђ: 'dj',
  Ј: 'J', ј: 'j',
  Љ: 'Lj', љ: 'lj',
  Њ: 'Nj', њ: 'nj',
  Ћ: 'C', ћ: 'c',
  Џ: 'Dz', џ: 'dz',
};

const GREEK_MAP: Record<string, string> = {
  Α: 'A', α: 'a', Ά: 'A', ά: 'a',
  Β: 'V', β: 'v',
  Γ: 'G', γ: 'g',
  Δ: 'D', δ: 'd',
  Ε: 'E', ε: 'e', Έ: 'E', έ: 'e',
  Ζ: 'Z', ζ: 'z',
  Η: 'I', η: 'i', Ή: 'I', ή: 'i',
  Θ: 'Th', θ: 'th',
  Ι: 'I', ι: 'i', Ί: 'I', ί: 'i', Ϊ: 'I', ϊ: 'i', ΐ: 'i',
  Κ: 'K', κ: 'k',
  Λ: 'L', λ: 'l',
  Μ: 'M', μ: 'm',
  Ν: 'N', ν: 'n',
  Ξ: 'X', ξ: 'x',
  Ο: 'O', ο: 'o', Ό: 'O', ό: 'o',
  Π: 'P', π: 'p',
  Ρ: 'R', ρ: 'r',
  Σ: 'S', σ: 's', ς: 's',
  Τ: 'T', τ: 't',
  Υ: 'Y', υ: 'y', Ύ: 'Y', ύ: 'y', Ϋ: 'Y', ϋ: 'y', ΰ: 'y',
  Φ: 'F', φ: 'f',
  Χ: 'Ch', χ: 'ch',
  Ψ: 'Ps', ψ: 'ps',
  Ω: 'O', ω: 'o', Ώ: 'O', ώ: 'o',
};

const LATIN_EXTENDED_MAP: Record<string, string> = {
  ß: 'ss', ẞ: 'SS',
  Æ: 'AE', æ: 'ae',
  Œ: 'OE', œ: 'oe',
  Ø: 'O', ø: 'o',
  Ł: 'L', ł: 'l',
  Đ: 'D', đ: 'd',
  Þ: 'Th', þ: 'th',
  Ð: 'D', ð: 'd',
  ı: 'i',
};

export function offlineTransliterate(input: string): string {
  if (!input) return input;
  let out = '';
  for (const ch of input) {
    if (CYRILLIC_MAP[ch] !== undefined) {
      out += CYRILLIC_MAP[ch];
    } else if (GREEK_MAP[ch] !== undefined) {
      out += GREEK_MAP[ch];
    } else if (LATIN_EXTENDED_MAP[ch] !== undefined) {
      out += LATIN_EXTENDED_MAP[ch];
    } else {
      out += ch;
    }
  }
  // Strip combining diacritics for clean poster display of extended Latin
  return out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
const CYRILLIC_OR_GREEK_RE = /[\u0370-\u03ff\u0400-\u04ff]/;

export function hasCJKScript(text: string): boolean {
  return CJK_RE.test(text);
}

export function hasCyrillicOrGreek(text: string): boolean {
  return CYRILLIC_OR_GREEK_RE.test(text);
}

export function detectScriptSummary(text: string): 'cjk' | 'cyrillic-greek' | 'latin' {
  if (hasCJKScript(text)) return 'cjk';
  if (hasCyrillicOrGreek(text)) return 'cyrillic-greek';
  return 'latin';
}
