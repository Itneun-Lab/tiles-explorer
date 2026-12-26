/** 한국어 조사 선택 — 이름이 끼어드는 메시지에서 "폴더을", "PowerShell를" 같은
 *  오류를 막는다. 마지막 글자의 받침(한글)이나 읽는 소리(숫자·영문)를 본다. */
export type JosaPair = '을/를' | '이/가' | '은/는' | '과/와' | '으로/로';

// 숫자를 읽었을 때의 받침: 0 영, 1 일(ㄹ), 3 삼, 6 육, 7 칠(ㄹ), 8 팔(ㄹ)은 받침 있음.
const DIGIT_FINAL: Record<string, 'none' | 'rieul' | 'other'> = {
  '0': 'other', '1': 'rieul', '2': 'none', '3': 'other', '4': 'none',
  '5': 'none', '6': 'other', '7': 'rieul', '8': 'rieul', '9': 'none',
};

/** 'none' = 받침 없음, 'rieul' = ㄹ 받침, 'other' = 그 밖의 받침. */
function finalSound(word: string): 'none' | 'rieul' | 'other' {
  // 끝의 괄호·따옴표·구두점·공백은 읽지 않는다("Windows (C:)" → C).
  const trimmed = word.replace(/[\s'"`)\]}>.,:;!?\\/]+$/u, '');
  const last = trimmed[trimmed.length - 1];
  if (!last) return 'none';
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28;
    return jong === 0 ? 'none' : jong === 8 ? 'rieul' : 'other';
  }
  if (last in DIGIT_FINAL) return DIGIT_FINAL[last];
  if (/[a-z]/i.test(last)) {
    // 영문은 흔한 발음 규칙으로 근사: -l(ㄹ), -m/-n/-ng, 파열음(-b,-ck,-k,-p,-t)은 받침.
    if (/l$/i.test(trimmed)) return 'rieul';
    if (/(?:[mn]|ng|[bkpt]|ck)$/i.test(trimmed)) return 'other';
    return 'none';
  }
  return 'none';
}

/** `josa('폴더', '을/를')` → '폴더를'. 단어 뒤에 맞는 조사를 붙여 돌려준다. */
export function josa(word: string, pair: JosaPair): string {
  const sound = finalSound(word);
  const [withFinal, withoutFinal] = pair.split('/') as [string, string];
  if (pair === '으로/로') return word + (sound === 'other' ? withFinal : withoutFinal);
  return word + (sound === 'none' ? withoutFinal : withFinal);
}
