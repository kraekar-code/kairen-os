import assert from "node:assert/strict";
import test from "node:test";
import { isHangUpCommand } from "./hang-up";

test("hears the command however the name is transcribed", () => {
  for (const said of ["Veqi raccroche", "Véqui, raccroche.", "Ok merci. Vicky raccroche !", "Veki tu peux raccrocher", "raccroche Veqi", "VEQI RACCROCHE"]) {
    assert.equal(isHangUpCommand(said), true, said);
  }
});

test("does not hang up on other sentences", () => {
  for (const said of ["raccroche", "Je raccroche le téléphone", "Veqi, rappelle-moi de raccrocher le tableau", "Veqi, quel est le statut ?", ""]) {
    assert.equal(isHangUpCommand(said), false, said);
  }
});
