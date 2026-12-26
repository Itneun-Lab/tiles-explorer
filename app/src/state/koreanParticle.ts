// Korean particles depend on whether the preceding word ends in a final consonant
// (받침): "PowerShell을", "폴더를", "패널이", "뷰어가".

type ParticlePair = "을/를" | "이/가" | "은/는" | "과/와";

const DIGIT_FINAL = new Set(["0", "1", "3", "6", "7", "8"]); // 영 일 삼 육 칠 팔

/** true/false when the spoken ending is known; null for symbols we can't judge. */
export function endsWithFinalConsonant(word: string): boolean | null {
  // A trailing parenthetical ("폴더 패널(C:\\a)") or quote doesn't carry the particle.
  let text = word.trim();
  for (let previous = ""; previous !== text;) {
    previous = text;
    text = text.replace(/\s*\([^()]*\)$/, "").replace(/["'”’」』\]]+$/, "").trim();
  }
  const last = text[text.length - 1];
  if (!last) return null;
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0;
  if (/[0-9]/.test(last)) return DIGIT_FINAL.has(last);
  if (/[a-z]/i.test(last)) return /(?:[lmn]|ng)$/i.test(text);
  return null;
}

/** `word` followed by the matching particle, e.g. withParticle("PowerShell", "을/를"). */
export function withParticle(word: string, pair: ParticlePair): string {
  const [consonant, vowel] = pair.split("/");
  const final = endsWithFinalConsonant(word);
  return word + (final === null ? `${consonant}(${vowel})` : final ? consonant : vowel);
}
