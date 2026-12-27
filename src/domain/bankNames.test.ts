import { describe, expect, it } from "vitest";
import { bankNameKey, cleanName, tidyCase } from "./bankNames";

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
