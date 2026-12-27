import { describe, expect, it } from "vitest";
import { bankNameKey, cleanName, normalise, type RuleShape, ruleFor, tidyCase } from "./payeeRules";

describe("cleanName", () => {
  it.each([
    ["TIM HORTONS #4412 TORONTO ON", "Tim Hortons"],
    ["SAVE ON FOODS #905 NEW WESTMINSTER", "Save On Foods"],
    ["STARBUCKS 4553 VANCOUVER", "Starbucks"],
    ["LONDON DRUGS 12 VANCOUVER", "London Drugs"],
    ["PETRO-CANADA 4410", "Petro-Canada"],
    ["CINEPLEX #4421 VANCOUVER", "Cineplex"],
    ["AMAZON.CA*2K4J81 AMAZON.CA ON", "Amazon.ca"],
    ["UBER CANADA/UBEREATS TORONTO", "Uber Canada/Ubereats"],
    ["VIA RAIL CANADA INC MONTREAL", "Via Rail Canada Inc"],
    ["REAL CDN SUPERSTORE #1523", "Real Cdn Superstore"],
    ["SPOTIFY STOCKHOLM", "Spotify Stockholm"],
    ["MONTHLY ACCOUNT FEE", "Monthly Account Fee"],
    ["SQ *BLUEBIRD CAFE VANCOUVER BC", "Bluebird Cafe"],
    ["PAYPAL *STEAM GAMES 4029357733", "Steam Games"],
  ])("tidies a merchant: %s", (description, name) => {
    expect(cleanName(description)).toBe(name);
  });

  it.each([
    ["INTERAC E-TRANSFER RECEIVED", "Interac e-Transfer received"],
    ["INTERAC E-TRANSFER FROM ILONA SMITH", "Interac e-Transfer from Ilona Smith"],
    ["E-TRANSFER SENT RENT", "Interac e-Transfer to Rent"],
    ["SEND E-TFR ***Q3x", "Interac e-Transfer sent"],
    ["E-TRANSFER AUTODEPOSIT JANE DOE", "Interac e-Transfer from Jane Doe"],
  ])("recognizes an Interac e-Transfer: %s", (description, name) => {
    expect(cleanName(description)).toBe(name);
  });

  it.each([
    ["PRE-AUTHORIZED DEBIT BELL CANADA", "Bell Canada"],
    ["PAD SHAW CABLESYSTEMS", "Shaw Cablesystems"],
    ["ONLINE BILL PAYMENT ICBC", "ICBC"],
    ["BC HYDRO PAYMENT", "BC Hydro"],
    ["AMEX BILL PAYMENT", "Amex"],
    ["PAYMENT RECEIVED - THANK YOU", "Payment received"],
  ])("recognizes a debit or bill payment: %s", (description, name) => {
    expect(cleanName(description)).toBe(name);
  });

  it("drops the conversion from a purchase in US dollars", () => {
    expect(cleanName("AMAZON.COM*US SEATTLE WA USD 23.00 @ 1.3912")).toBe("Amazon.com");
    expect(cleanName("NETFLIX.COM LOS GATOS CA USD 15.49 @ 1.3850")).toBe("Netflix.com Los Gatos");
  });

  it("keeps a name already in mixed case", () => {
    expect(tidyCase("Save-On-Foods")).toBe("Save-On-Foods");
    expect(cleanName("")).toBe("");
  });
});

describe("bankNameKey", () => {
  it("is the same for the same shop, and null for a name that could be anyone's", () => {
    expect(bankNameKey("TIM HORTONS #4412 TORONTO ON")).toBe("tim hortons");
    expect(bankNameKey("Tim Hortons  #2241")).toBe("tim hortons");
    expect(bankNameKey("INTERAC E-TRANSFER FROM ILONA SMITH")).toBe("interac e-transfer from ilona smith");
    for (const text of ["", "SEND E-TFR ***Q3x", "PAYMENT RECEIVED - THANK YOU", "CHEQUE 104", "PAYPAL *", "SQ *"])
      expect(bankNameKey(text)).toBeNull();
  });
});

describe("ruleFor", () => {
  const rule = (id: string, match: RuleShape["match"], pattern: string): RuleShape => ({
    id,
    match,
    pattern: normalise(pattern),
    payeeId: null,
    categoryId: null,
  });

  it("matches the bank's text or the payee's name, ignoring case and spacing", () => {
    const rules = [rule("r1", "contains", "tim hortons")];
    expect(ruleFor(rules, { description: "TIM  HORTONS #2241" })?.id).toBe("r1");
    expect(ruleFor(rules, { description: "THE BAY", name: "Tim Hortons" })?.id).toBe("r1");
    expect(ruleFor(rules, { description: "STARBUCKS" })).toBeNull();
  });

  it("chooses the most specific rule", () => {
    const rules = [
      rule("c", "contains", "uber"),
      rule("c2", "contains", "ubereats"),
      rule("s", "starts_with", "uber canada"),
      rule("e", "exact", "uber canada/ubereats"),
    ];
    expect(ruleFor(rules, { description: "UBER CANADA/UBEREATS" })?.id).toBe("e");
    expect(ruleFor(rules, { description: "UBER CANADA/UBEREATS TORONTO" })?.id).toBe("s");
    expect(ruleFor(rules, { description: "SQ *UBEREATS" })?.id).toBe("c2");
    expect(ruleFor(rules, { description: "UBER TRIP" })?.id).toBe("c");
  });
});
