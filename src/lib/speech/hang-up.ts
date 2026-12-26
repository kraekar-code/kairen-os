/**
 * The spoken command that ends a call with Veqi: "Veqi, raccroche" (or
 * "raccroche, Veqi"). Speech-to-text spells the name many ways (Véqui, Veki,
 * Vicky…), so any word starting with V near "raccroche" counts; "raccroche"
 * alone does not, so a sentence about hanging up is not taken as the command.
 */
const NAME = String.raw`v[a-zà-ÿ]{1,6}`;
const HANG_UP = String.raw`raccroch(?:e|es|ez|er)?`;
const COMMAND = new RegExp(String.raw`(?:^|[^a-zà-ÿ])(?:${NAME}[\s,.!-]+(?:tu\s+peux\s+)?${HANG_UP}|${HANG_UP}[\s,.!-]+${NAME})(?![a-zà-ÿ])`, "i");

export function isHangUpCommand(transcript: string): boolean {
  return COMMAND.test(transcript.normalize("NFC"));
}
