// One Pass, No Library — fastest phone normalizer.
//
// Every line is handled in a single left-to-right scan: first the
// extension tail is found and validated, then digits are collected
// while punctuation is dropped, then the international prefix,
// calling code, trunk zero and national-length rules from the kit
// table are applied in order. There is no regex anywhere and no
// per-line allocation beyond the digit string itself.
//
// The calling-code table is a flat Map keyed by the code. Lookup
// tries three digits, then two, then one; no code in the table is
// a prefix of another, so the first hit is the only possible hit
// and there is never a longer code hiding behind a shorter one.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// calling code -> [has a trunk 0, allowed national lengths as a
// bit mask indexed by length]
const CALLING_CODES = new Map<string, [boolean, number]>([
  ['1', [false, 1 << 10]], ['20', [true, 0b111 << 8]], ['27', [true, 1 << 9]],
  ['30', [false, 1 << 10]], ['31', [true, 1 << 9]], ['32', [true, 0b11 << 8]],
  ['33', [true, 1 << 9]], ['34', [false, 1 << 9]], ['39', [false, 0b111111 << 6]],
  ['40', [true, 1 << 9]], ['41', [true, 1 << 9]], ['44', [true, 0b11 << 9]],
  ['45', [false, 1 << 8]], ['46', [true, 0b111 << 7]], ['47', [false, 1 << 8]],
  ['48', [false, 1 << 9]], ['49', [true, 0b111111 << 6]], ['51', [true, 0b11 << 8]],
  ['52', [false, 1 << 10]], ['55', [true, 0b11 << 10]], ['56', [false, 1 << 9]],
  ['60', [true, 0b111 << 8]], ['61', [true, 1 << 9]], ['64', [true, 0b111 << 8]],
  ['65', [false, 1 << 8]], ['66', [true, 0b11 << 8]], ['81', [true, 0b11 << 9]],
  ['82', [true, 0b111 << 8]], ['84', [true, 0b11 << 9]], ['86', [true, 0b11 << 10]],
  ['90', [true, 1 << 10]], ['91', [true, 1 << 10]], ['92', [true, 0b11 << 9]],
  ['94', [true, 1 << 9]], ['212', [true, 1 << 9]], ['234', [true, (1 << 8) | (1 << 10)]],
  ['254', [true, 1 << 9]], ['351', [false, 1 << 9]], ['353', [true, 0b111 << 7]],
  ['380', [true, 1 << 9]], ['420', [false, 1 << 9]], ['852', [false, 1 << 8]],
  ['886', [true, 0b11 << 8]], ['966', [true, 1 << 9]], ['971', [true, 0b11 << 8]],
  ['972', [true, 0b11 << 8]],
]);

// Extension markers, longest first so "extension" wins over "ext".
const EXTENSION_MARKERS = ['extension', 'ext.', 'ext', 'x', '#'];

function normalize(line: string): string {
  // 1. Extension tail: it starts at the first letter or '#', and
  //    everything from there must be marker, spaces, 1-6 digits,
  //    spaces. Anything else makes the whole line invalid.
  let numberEnd = line.length;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    const isLetter = (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    if (!isLetter && c !== 35) continue;
    const tail = line.slice(i).toLowerCase();
    let rest: string | null = null;
    for (const marker of EXTENSION_MARKERS) {
      if (tail.startsWith(marker)) {
        rest = tail.slice(marker.length);
        break;
      }
    }
    if (rest === null) return 'INVALID';
    let j = 0;
    while (j < rest.length && (rest[j] === ' ' || rest[j] === '\t')) j++;
    let extensionDigits = 0;
    while (j < rest.length && rest[j] >= '0' && rest[j] <= '9') {
      j++;
      extensionDigits++;
    }
    if (extensionDigits < 1 || extensionDigits > 6) return 'INVALID';
    while (j < rest.length && (rest[j] === ' ' || rest[j] === '\t')) j++;
    if (j !== rest.length) return 'INVALID';
    numberEnd = i;
    break;
  }

  // 2. Collect digits from the number part. One '+' is allowed,
  //    before any digit; spaces, tabs, dashes, dots, slashes and
  //    parentheses are noise and dropped wherever they stand.
  let digits = '';
  let sawPlus = false;
  for (let i = 0; i < numberEnd; i++) {
    const c = line.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      digits += line[i];
    } else if (c === 43) {
      if (sawPlus || digits.length > 0) return 'INVALID';
      sawPlus = true;
    } else if (
      c === 32 || c === 9 || c === 45 || c === 46 ||
      c === 47 || c === 40 || c === 41
    ) {
      // separator noise
    } else {
      return 'INVALID';
    }
  }
  if (digits.length === 0) return 'INVALID';

  // 3. International prefix, when no '+' was given. The first
  //    fitting case wins: 00, then 011, then a bare trunk zero is
  //    invalid, then a 10-digit number starting 2-9 is North
  //    American and done.
  if (!sawPlus) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.startsWith('011')) digits = digits.slice(3);
    else if (digits[0] === '0') return 'INVALID';
    else if (digits.length === 10 && digits[0] >= '2') return '+1' + digits;
  }

  // 4. Calling code: longest candidate first.
  let code = '';
  let rule: [boolean, number] | undefined;
  for (const length of [3, 2, 1]) {
    const candidate = digits.slice(0, length);
    const hit = CALLING_CODES.get(candidate);
    if (hit) {
      code = candidate;
      rule = hit;
      break;
    }
  }
  if (!rule) return 'INVALID';
  let national = digits.slice(code.length);

  // 5. Drop one trunk zero where the table says there is one.
  if (rule[0] && national[0] === '0') national = national.slice(1);

  // 6. National length must be allowed, and the leading digit must
  //    be legal: 2-9 for code 1, non-zero elsewhere except Italy
  //    (39), whose leading zero is part of the number.
  if (!(rule[1] & (1 << national.length))) return 'INVALID';
  if (code === '1') {
    if (national[0] < '2') return 'INVALID';
  } else if (code !== '39' && national[0] === '0') {
    return 'INVALID';
  }
  return '+' + code + national;
}

// The kit hands over one .in file in /input and expects the same
// name with .out in /output; both folders can be redirected for
// local runs.
const inDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const inputName = readdirSync(inDir).find((f) => f.endsWith('.in'))!;
const text = readFileSync(join(inDir, inputName), 'utf8');
const lines = text.split('\n');
if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
const answers = lines.map((raw) =>
  normalize(raw.endsWith('\r') ? raw.slice(0, -1) : raw),
);
mkdirSync(outDir, { recursive: true });
writeFileSync(
  join(outDir, inputName.slice(0, -3) + '.out'),
  answers.length ? answers.join('\n') + '\n' : '',
  'utf8',
);
