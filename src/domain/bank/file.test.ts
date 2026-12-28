import { describe, expect, it } from "vitest";
import {
  type CsvMapping,
  decodeFile,
  fileParts,
  guessDateOrder,
  guessMapping,
  isOfx,
  looksLikeHeader,
  mappingFor,
  parseAmount,
  parseCsv,
  parseDate,
  parseOfx,
  readCsv,
  withColumnNames,
} from "./file";

describe("amounts", () => {
  it.each([
    ["12.34", 1234],
    ["-12.34", -1234],
    ["1,234.56", 123456],
    ["$1,234.5", 123450],
    ["-$5", -500],
    ["(12.00)", -1200],
    ["12.00-", -1200],
    ["12.00 DR", -1200],
    ["12.00 CR", 1200],
    ["CA$ 3.10", 310],
    [".5", 50],
    ["12.340", 1234],
    ["12.50$", 1250],
    ["-12.50 $", -1250],
    ["CAD 12.50", 1250],
    ["-CAD 12.50", -1250],
    ["CAD $12.50", 1250],
    ["12.50 CAD", 1250],
    ["12,50", 1250],
    ["-1 234,56 $", -123456],
    ["1\u202f234,5", 123450],
    ["1.234,56", 123456],
    ["1,234", 123400],
  ])("reads %s", (text, cents) => expect(parseAmount(text, "CAD")).toBe(cents));

  it.each(["", "abc", "12.345", "1,23.00", "12..0", "REF1234", "1.23,45", "12,3456"])("refuses %j", (text) =>
    expect(parseAmount(text, "CAD")).toBeNull(),
  );

  it("reads amounts in the plan's currency's minor unit", () => {
    expect(parseAmount("¥1,200", "JPY")).toBe(1200);
    expect(parseAmount("-1200 JPY", "JPY")).toBe(-1200);
    expect(parseAmount("1200.00", "JPY")).toBe(1200);
    expect(parseAmount("1200.50", "JPY")).toBeNull();
    expect(parseAmount("US$12.34", "USD")).toBe(1234);
    expect(parseAmount("€ 12,50", "EUR")).toBe(1250);
    expect(parseAmount("1200,50", "JPY")).toBeNull();
    expect(parseAmount("1.234", "BHD")).toBe(1234);
  });
});

describe("decodeFile", () => {
  const text = "Date,Description,Amount\n2026-12-01,CAFÉ MÉTRO,-5.00\n";
  const utf16 = (value: string, bigEndian = false) => {
    const bytes = new Uint8Array(value.length * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < value.length; i++) view.setUint16(i * 2, value.charCodeAt(i), !bigEndian);
    return bytes;
  };
  /** Every character here has the same number in Windows-1252 as in Unicode. */
  const windows1252 = (value: string) => Uint8Array.from(value, (ch) => ch.charCodeAt(0));

  it.each([
    ["UTF-8", new TextEncoder().encode(text)],
    ["UTF-8 with a byte-order mark", new TextEncoder().encode(`\uFEFF${text}`)],
    ["UTF-16", utf16(`\uFEFF${text}`)],
    ["big-endian UTF-16", utf16(`\uFEFF${text}`, true)],
    ["UTF-16 with no byte-order mark", utf16(text)],
    ["big-endian UTF-16 with no byte-order mark", utf16(text, true)],
    ["Windows-1252", windows1252(text)],
  ])("reads %s", (_name, bytes) =>
    expect(parseCsv(decodeFile(bytes))[1]).toEqual(["2026-12-01", "CAFÉ MÉTRO", "-5.00"]),
  );

  it("reads the accents in an OFX file written in Windows-1252", () => {
    const ofx =
      "OFXHEADER:100\r\nENCODING:USASCII\r\nCHARSET:1252\r\n\r\n<OFX><STMTRS><ACCTID>1<BANKTRANLIST><STMTTRN><DTPOSTED>20261201<TRNAMT>-5.00<FITID>1<NAME>CAFÉ MÉTRO</STMTTRN></BANKTRANLIST></STMTRS></OFX>";
    expect(parseOfx(decodeFile(windows1252(ofx)), "CAD")[0]?.file.transactions[0]?.description).toBe("CAFÉ MÉTRO");
  });

  it("reads an empty file as nothing", () => expect(decodeFile(new Uint8Array())).toBe(""));
});

describe("fileParts", () => {
  const on = (day: number, id: number) => ({ date: `2026-12-0${day}`, id });
  it("goes oldest first and keeps each day whole", () => {
    expect(fileParts([on(3, 1), on(2, 2), on(2, 3), on(1, 4), on(1, 5)], 3)).toEqual([
      [on(1, 4), on(1, 5)],
      [on(2, 2), on(2, 3), on(3, 1)],
    ]);
    expect(fileParts([], 3)).toEqual([]);
  });
  it("splits only a day larger than a part", () => {
    expect(fileParts([on(1, 1), on(1, 2), on(1, 3)], 2)).toEqual([[on(1, 1), on(1, 2)], [on(1, 3)]]);
  });
});

describe("dates", () => {
  it("reads numbers in the order given, and names of months in any order", () => {
    expect(parseDate("12/05/2026", "mdy")).toBe("2026-12-05");
    expect(parseDate("12/05/2026", "dmy")).toBe("2026-05-12");
    expect(parseDate("2026-12-05", "dmy")).toBe("2026-12-05");
    expect(parseDate("20261205", "mdy")).toBe("2026-12-05");
    expect(parseDate("20261205120000[-8:PST]", "ymd")).toBeNull();
    expect(parseDate("Dec 5, 2026", "dmy")).toBe("2026-12-05");
    expect(parseDate("05 Dec 2026", "mdy")).toBe("2026-12-05");
    expect(parseDate("5-Dec-26", "mdy")).toBe("2026-12-05");
    expect(parseDate("2026-12-05 14:03:00", "mdy")).toBe("2026-12-05");
    expect(parseDate("02/30/2026", "mdy")).toBeNull();
    expect(parseDate("Description", "mdy")).toBeNull();
  });

  it("guesses the order, and says when the file could be either", () => {
    expect(guessDateOrder(["12/15/2026", "12/01/2026"])).toEqual({ order: "mdy", ambiguous: false });
    expect(guessDateOrder(["15/12/2026", "01/12/2026"])).toEqual({ order: "dmy", ambiguous: false });
    expect(guessDateOrder(["12/05/2026", "12/06/2026"])).toEqual({ order: "mdy", ambiguous: true });
    expect(guessDateOrder(["2026-12-05"])).toEqual({ order: "ymd", ambiguous: false });
  });
});

describe("CSV", () => {
  it("tells a row that names the columns from a transaction", () => {
    expect(looksLikeHeader(["Date", "Description", "Amount"], "CAD")).toBe(true);
    expect(looksLikeHeader(["2026-12-14", "Costco", "-12.50"], "CAD")).toBe(false);
  });

  it("handles quotes, doubled quotes, line breaks in quotes, semicolons and a byte-order mark", () => {
    expect(parseCsv('﻿a,"b, c","say ""hi"""\r\n1,"two\nlines",3\n\n')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["1", "two\nlines", "3"],
    ]);
    expect(parseCsv("a;b;c\n1;2;3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("reads a TD file with no header: date, description, money out, money in, balance", () => {
    const rows = parseCsv(
      [
        "12/01/2026,TIM HORTONS #2241,4.25,,1995.75",
        "12/02/2026,PAYROLL DEPOSIT ACME,,2500.00,4495.75",
        "12/02/2026,TIM HORTONS #2241,4.25,,4491.50",
      ].join("\n"),
    );
    const mapping = guessMapping(rows, "CAD")!;
    expect(mapping).toEqual({
      hasHeader: false,
      date: 0,
      dateOrder: "mdy",
      description: [1],
      amount: { kind: "two", out: 2, in: 3 },
    });
    const file = readCsv(rows, mapping, "CAD");
    expect(file.problems).toEqual([]);
    expect(file.transactions.map((t) => [t.date, t.amount, t.description])).toEqual([
      ["2026-12-01", -425, "TIM HORTONS #2241"],
      ["2026-12-02", 250000, "PAYROLL DEPOSIT ACME"],
      ["2026-12-02", -425, "TIM HORTONS #2241"],
    ]);
    // Two alike on one day get different IDs, and reading the file again gives the same ones.
    const ids = file.transactions.map((t) => t.providerTxnId);
    expect(new Set(ids).size).toBe(3);
    expect(readCsv(rows, mapping, "CAD").transactions.map((t) => t.providerTxnId)).toEqual(ids);
  });

  it("reads an RBC file with a header and two description columns", () => {
    const rows = parseCsv(
      [
        "Account Type,Account Number,Transaction Date,Cheque Number,Description 1,Description 2,CAD$,USD$",
        'Chequing,01234-5678901,12/3/2026,,"SAVE ON FOODS #905","NEW WESTMINSTER",-42.17,',
        "Chequing,01234-5678901,12/4/2026,,e-Transfer received,Ilona,100.00,",
      ].join("\n"),
    );
    const mapping = guessMapping(rows, "CAD")!;
    expect(mapping).toMatchObject({
      hasHeader: true,
      date: 2,
      description: [4, 5],
      amount: { kind: "one", column: 6, flip: false },
    });
    expect(readCsv(rows, mapping, "CAD").transactions.map((t) => [t.date, t.amount, t.description])).toEqual([
      ["2026-12-03", -4217, "SAVE ON FOODS #905 NEW WESTMINSTER"],
      ["2026-12-04", 10000, "e-Transfer received Ilona"],
    ]);
  });

  it("flips a card's amounts where spending is positive, and lists rows it can't read", () => {
    const rows = parseCsv(
      [
        "Date,Description,Amount",
        "05 Dec 2026,AMAZON.CA,28.26",
        "06 Dec 2026,PAYMENT RECEIVED - THANK YOU,-500.00",
        "soon,LATE ROW,1.00",
        "07 Dec 2026,NO AMOUNT,",
      ].join("\n"),
    );
    const mapping = { ...guessMapping(rows, "CAD")!, amount: { kind: "one" as const, column: 2, flip: true } };
    const file = readCsv(rows, mapping, "CAD");
    expect(file.transactions.map((t) => t.amount)).toEqual([-2826, 50000]);
    expect(file.problems).toEqual([
      { row: 4, message: 'The date "soon" can\'t be read.' },
      { row: 5, message: "The amount can't be read." },
    ]);
  });
});

describe("the columns remembered for an account's next file", () => {
  const rows = (...lines: string[]) => parseCsv(lines.join("\n"));
  const read = (file: string[][], mapping: CsvMapping | null) =>
    readCsv(file, mapping!, "CAD").transactions.map((t) => [t.date, t.amount]);
  const oneColumn: CsvMapping = {
    hasHeader: false,
    date: 0,
    dateOrder: "mdy",
    description: [1],
    amount: { kind: "one", column: 2, flip: true },
  };

  it("are worked out again for a file with money out and in apart, and its dates the other way", () => {
    const file = rows(
      "Transaction Date,Details,Debit,Credit",
      "05/12/2026,HYDRO BILL,80.50,",
      "15/12/2026,REFUND,,20.00",
      "16/12/2026,BOOKSHOP,31.10,",
    );
    const mapping = mappingFor(file, oneColumn, "CAD");
    expect(mapping).toEqual(guessMapping(file, "CAD"));
    expect(read(file, mapping)).toEqual([
      ["2026-12-05", -8050],
      ["2026-12-15", 2000],
      ["2026-12-16", -3110],
    ]);
  });

  it("stay as they were set for a file laid out the same", () => {
    const last = rows("Date,Posted,Details,Amount", "12/01/2026,12/02/2026,CAFE,4.25");
    const set: CsvMapping = {
      hasHeader: true,
      date: 1,
      dateOrder: "mdy",
      description: [2],
      amount: { kind: "one", column: 3, flip: true },
    };
    // The second row isn't posted yet, so a guess would read more of the file.
    const next = rows(
      "Date,Posted,Details,Amount,Balance",
      "12/08/2026,12/09/2026,CAFE,4.25,10.00",
      "12/09/2026,,BOOKSHOP,31.10,41.10",
    );
    const remembered = withColumnNames(last, set);
    expect(mappingFor(next, remembered, "CAD")).toEqual(remembered);
    expect(mappingFor(last, set, "CAD")).toEqual(set);
    expect(mappingFor(rows("12/08/2026,CAFE,4.25"), oneColumn, "CAD")).toEqual(oneColumn);
  });

  it("are worked out again when their names change, even if every row could be read", () => {
    const last = rows("Date,Details,Amount", "12/01/2026,CAFE,-4.25");
    const remembered = withColumnNames(last, guessMapping(last, "CAD")!);
    const debits = rows("Date,Details,Debit,Credit", "12/08/2026,CAFE,4.25,");
    expect(read(debits, mappingFor(debits, remembered, "CAD"))).toEqual([["2026-12-08", -425]]);
    const balance = rows("Date,Details,Balance,Amount", "12/08/2026,CAFE,95.75,-4.25");
    expect(read(balance, mappingFor(balance, remembered, "CAD"))).toEqual([["2026-12-08", -425]]);
  });

  it("aren't used as money out and in when the file has an amount and a balance there", () => {
    const two: CsvMapping = { ...oneColumn, amount: { kind: "two", out: 2, in: 3 } };
    const file = rows("12/08/2026,CAFE,-4.25,95.75", "12/09/2026,PAY,100.00,195.75");
    expect(read(file, mappingFor(file, two, "CAD"))).toEqual([
      ["2026-12-08", -425],
      ["2026-12-09", 10000],
    ]);
  });

  it("keep their places and take the date order that reads more dates", () => {
    const file = rows("08/12/2026,CAFE,4.25", "15/12/2026,BOOKSHOP,31.10");
    expect(mappingFor(file, oneColumn, "CAD")).toEqual({ ...oneColumn, dateOrder: "dmy" });
  });

  it("keep that spending is positive when one amount column moves", () => {
    const file = rows("Date,Card,Details,Amount", "12/08/2026,Visa,CAFE,4.25");
    expect(read(file, mappingFor(file, oneColumn, "CAD"))).toEqual([["2026-12-08", -425]]);
  });

  it("don't take a title in the first row for the columns' names", () => {
    const set: CsvMapping = { ...oneColumn, hasHeader: true };
    expect(withColumnNames(rows("Card ending 1234", "12/08/2026,CAFE,4.25"), set)).toEqual(set);
  });
});

describe("OFX and QFX", () => {
  const sgml = `OFXHEADER:100
DATA:OFXSGML

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>0004<ACCTID>123456789<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261201<DTEND>20261210
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203120000[-8:PST]<TRNAMT>-42.17<FITID>9001<NAME>SAVE ON FOODS #905<MEMO>NEW WESTMINSTER BC
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261204<TRNAMT>100.00<FITID>9002<NAME>E-TRANSFER &amp; MORE</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261205<TRNAMT>-4.25<FITID>9002<NAME>TIM HORTONS
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>bad<TRNAMT>-1<NAME>BROKEN
</BANKTRANLIST><LEDGERBAL><BALAMT>1953.58<DTASOF>20261210</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CCACCTFROM><ACCTID>371111112222</CCACCTFROM>
<BANKTRANLIST><STMTTRN><DTPOSTED>20261206<TRNAMT>-28.26<FITID>A1<NAME>AMAZON.CA</STMTTRN></BANKTRANLIST>
</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;

  it("reads each statement's transactions, IDs and balance, in SGML or XML", () => {
    expect(isOfx(sgml)).toBe(true);
    expect(isOfx("Date,Amount\n")).toBe(false);
    const [bank, card] = parseOfx(sgml, "CAD");
    expect(bank).toMatchObject({ id: "123456789", mask: "6789", kind: "bank" });
    expect(bank!.file.transactions.map((t) => [t.providerTxnId.slice(0, 8), t.date, t.amount, t.description])).toEqual([
      ["ofx:9001", "2026-12-03", -4217, "SAVE ON FOODS #905 NEW WESTMINSTER BC"],
      ["ofx:9002", "2026-12-04", 10000, "E-TRANSFER & MORE"],
      // The bank repeated an ID: this one gets a derived ID instead.
      ["derived:", "2026-12-05", -425, "TIM HORTONS"],
    ]);
    expect(bank!.file.problems).toEqual([{ row: 4, message: "Transaction 4 has no date or amount that can be read." }]);
    expect(bank!.file.balance).toEqual({ amount: 195358, date: "2026-12-10" });
    expect(card).toMatchObject({ id: "371111112222", mask: "2222", kind: "card" });
    expect(card!.file.transactions).toHaveLength(1);

    const xml = sgml.replace(
      /<(TRNAMT|FITID|NAME|MEMO|DTPOSTED|TRNTYPE|ACCTID|BALAMT|DTASOF)>([^<\n]*)/g,
      "<$1>$2</$1>",
    );
    expect(parseOfx(xml, "CAD")[0]!.file.transactions.map((t) => t.amount)).toEqual([-4217, 10000, -425]);
  });

  it("decodes escaped characters once", () => {
    const [bank] = parseOfx(
      sgml.replace("E-TRANSFER &amp; MORE", "A &amp;lt; B &lt;C&gt; D&apos;S &quot;E&quot;"),
      "CAD",
    );
    expect(bank!.file.transactions[1]!.description).toBe(`A &lt; B <C> D'S "E"`);
  });
});
