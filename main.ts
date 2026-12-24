// One Pass, No Library — fastest phone normalizer.
// The whole job is a single left-to-right scan per line: find the
// extension tail, strip noise while collecting digits, then apply
// the prefix / calling-code / trunk / length rules from the kit's
// table. No regex, no per-line allocation beyond the digit string,
// and the calling-code table is a flat Map keyed by the code itself
// so lookup is one hash probe per candidate length (3, then 2, 1 —
// no code prefixes another, so the first hit is the only hit).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// code -> [has trunk 0, allowed national lengths as a bit mask by length]
const TABLE = new Map<string, [boolean, number]>([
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

const MARKERS = ['extension', 'ext.', 'ext', 'x', '#'];

function normalize(line: string): string {
  // Step 1: extension tail, starting at the first letter or '#'.
  let end = line.length;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 35) {
      const tail = line.slice(i).toLowerCase();
      let rest: string | null = null;
      for (const marker of MARKERS) {
        if (tail.startsWith(marker)) { rest = tail.slice(marker.length); break; }
      }
      if (rest === null) return 'INVALID';
      let j = 0;
      while (j < rest.length && (rest[j] === ' ' || rest[j] === '\t')) j++;
      let digits = 0;
      while (j < rest.length && rest[j] >= '0' && rest[j] <= '9') { j++; digits++; }
      if (digits < 1 || digits > 6) return 'INVALID';
      while (j < rest.length && (rest[j] === ' ' || rest[j] === '\t')) j++;
      if (j !== rest.length) return 'INVALID';
      end = i;
      break;
    }
  }
  // Step 2: characters. Collect digits; at most one '+', before digits.
  let digits = '';
  let plus = false;
  for (let i = 0; i < end; i++) {
    const c = line.charCodeAt(i);
    if (c >= 48 && c <= 57) digits += line[i];
    else if (c === 43) {
      if (plus || digits.length > 0) return 'INVALID';
      plus = true;
    } else if (c === 32 || c === 9 || c === 45 || c === 46 || c === 47 || c === 40 || c === 41) {
      // noise, dropped wherever it stands
    } else return 'INVALID';
  }
  if (digits.length === 0) return 'INVALID';
  // Step 3: international prefix, first fitting case wins.
  if (!plus) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.startsWith('011')) digits = digits.slice(3);
    else if (digits[0] === '0') return 'INVALID';
    else if (digits.length === 10 && digits[0] >= '2') return '+1' + digits;
  }
  // Step 4: calling code (3, then 2, then 1 digits).
  let code = '';
  let rule: [boolean, number] | undefined;
  for (const len of [3, 2, 1]) {
    const candidate = digits.slice(0, len);
    const hit = TABLE.get(candidate);
    if (hit) { code = candidate; rule = hit; break; }
  }
  if (!rule) return 'INVALID';
  let national = digits.slice(code.length);
  // Step 5: one trunk 0 where the table gives one.
  if (rule[0] && national[0] === '0') national = national.slice(1);
  // Step 6: length and leading digit.
  if (!(rule[1] & (1 << national.length))) return 'INVALID';
  if (code === '1') { if (national[0] < '2') return 'INVALID'; }
  else if (code !== '39' && national[0] === '0') return 'INVALID';
  return '+' + code + national;
}

const inDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const name = readdirSync(inDir).find((f) => f.endsWith('.in'))!;
const text = readFileSync(join(inDir, name), 'utf8');
const lines = text.split('\n');
if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
const answers = lines.map((raw) =>
  normalize(raw.endsWith('\r') ? raw.slice(0, -1) : raw));
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, name.slice(0, -3) + '.out'),
  answers.length ? answers.join('\n') + '\n' : '', 'utf8');
