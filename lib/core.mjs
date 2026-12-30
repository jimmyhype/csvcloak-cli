// src/core/csv.ts
function detectDelimiter(sample) {
  const firstLineEnd = sample.search(/\r?\n|\r/);
  const firstLine = firstLineEnd === -1 ? sample : sample.slice(0, firstLineEnd);
  let commas = 0;
  let tabs = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === ",") commas++;
      else if (ch === "	") tabs++;
      else if (ch === ";") semis++;
    }
  }
  if (tabs > commas && tabs >= semis) return "	";
  if (semis > commas && semis > tabs) return ";";
  return ",";
}
function parseCsv(input) {
  const hadBom = input.startsWith("\uFEFF");
  const text = hadBom ? input.slice(1) : input;
  const detectedLineEnding = text.includes("\r\n") ? "\r\n" : "\n";
  if (!text.trim()) {
    return { headers: [], rows: [], hadBom, delimiter: ",", detectedLineEnding };
  }
  const delimiter = detectDelimiter(text);
  const records = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      records.push(row);
      row = [];
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      records.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }
  const nonEmpty = records.filter((r) => r.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length === 0) {
    return { headers: [], rows: [], hadBom, delimiter, detectedLineEnding };
  }
  const headers = nonEmpty[0].map((h) => h.trim());
  const rows = nonEmpty.slice(1).map((r) => {
    if (r.length < headers.length) {
      return [...r, ...Array(headers.length - r.length).fill("")];
    }
    return r;
  });
  return { headers, rows, hadBom, delimiter, detectedLineEnding };
}
function escapeCsvCell(raw, delimiter, neutralizeFormulas) {
  let val = raw ?? "";
  if (neutralizeFormulas && val.length > 0) {
    const isNegativeNumber = /^-\s*[$€£]?\s*\d[\d,.]*$/.test(val.trim());
    if (!isNegativeNumber && /^[=+\-@\t\r]/.test(val)) {
      val = `'${val}`;
    }
  }
  const needsQuote = val.includes(delimiter) || /["\r\n]/.test(val);
  if (needsQuote) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}
function serializeCsv(headers, rows, options = {}) {
  const delimiter = options.delimiter ?? ",";
  const eol = options.lineEnding ?? "\n";
  const neutralize = options.neutralizeFormulas ?? false;
  const lines = [headers.map((h) => escapeCsvCell(h, delimiter, false)).join(delimiter)];
  for (const r of rows) {
    lines.push(headers.map((_, idx) => escapeCsvCell(r[idx] ?? "", delimiter, neutralize)).join(delimiter));
  }
  const body = lines.join(eol) + eol;
  return options.includeBom ? `\uFEFF${body}` : body;
}

// src/core/zip.ts
var CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}
function crc32(bytes) {
  let crc = 4294967295;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 255] ^ crc >>> 8;
  }
  return (crc ^ 4294967295) >>> 0;
}
function dosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = hours << 11 | minutes << 5 | seconds;
  const dosDate = year - 1980 << 9 | month << 5 | day;
  return { dosTime, dosDate };
}
function buildZip(entries, now = /* @__PURE__ */ new Date()) {
  const encoder2 = new TextEncoder();
  const { dosTime, dosDate } = dosDateTime(now);
  const localParts = [];
  const centralParts = [];
  const prepared = [];
  let offset = 0;
  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, "").replace(/\\/g, "/");
    const nameBytes = encoder2.encode(cleanName);
    const dataBytes = typeof entry.content === "string" ? encoder2.encode(entry.content) : entry.content;
    const checksum = crc32(dataBytes);
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 67324752, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 2048, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);
    prepared.push({ nameBytes, dataBytes, crc: checksum, offset });
    localParts.push(lfh, dataBytes);
    offset += lfh.length + dataBytes.length;
  }
  const centralOffset = offset;
  let centralSize = 0;
  for (const item of prepared) {
    const cdh = new Uint8Array(46 + item.nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 33639248, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 2048, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, item.crc, true);
    cv.setUint32(20, item.dataBytes.length, true);
    cv.setUint32(24, item.dataBytes.length, true);
    cv.setUint16(28, item.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, item.offset, true);
    cdh.set(item.nameBytes, 46);
    centralParts.push(cdh);
    centralSize += cdh.length;
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 101010256, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, prepared.length, true);
  ev.setUint16(10, prepared.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);
  const totalLength = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

// src/core/presets.ts
var ROLE_LABELS = {
  keep: "Keep intact",
  vendor: "Vendor / Merchant ([VENDOR_NNN])",
  client: "Client / Customer ([CLIENT_NNN])",
  person: "Person / Employee / Payee ([PERSON_NNN])",
  taxId: "SSN / EIN / ITIN ([TAXID_NNN])",
  account: "Bank Account ([ACCT_NNN])",
  iban: "IBAN ([IBAN_NNN])",
  routing: "Routing / ABA ([ROUTING_NNN])",
  card: "Card Number ([CARD_NNN])",
  email: "Email ([EMAIL_NNN])",
  phone: "Phone ([PHONE_NNN])",
  address: "Street Address / ZIP ([ADDR_NNN])",
  memo: "Memo / Description (Free-text Scrub)",
  amount: "Amount (Numeric Sanity)",
  debit: "Debit Outflow (Numeric Sanity)",
  credit: "Credit Inflow (Numeric Sanity)",
  date: "Date (Keep intact)"
};
var ROLE_PREFIX = {
  vendor: "VENDOR",
  client: "CLIENT",
  person: "PERSON",
  taxId: "TAXID",
  account: "ACCT",
  iban: "IBAN",
  routing: "ROUTING",
  card: "CARD",
  email: "EMAIL",
  phone: "PHONE",
  address: "ADDR"
};
function normalizeHeader(header) {
  return header.toLowerCase().replace(/^\uFEFF/, "").replace(/[^a-z0-9]+/g, "").trim();
}
var PRESETS = [
  {
    id: "chase",
    label: "Chase Bank / Card",
    signatures: ["details", "postingdate", "postdate", "description", "amount", "type", "balance", "checkorslip"],
    minScore: 4,
    columnOverrides: {
      details: "keep",
      postingdate: "date",
      postdate: "date",
      transactiondate: "date",
      description: "memo",
      amount: "amount",
      type: "keep",
      category: "keep",
      balance: "keep",
      checkorslip: "keep",
      memo: "memo",
      accountnumber: "account",
      cardmember: "person"
    }
  },
  {
    id: "bofa",
    label: "Bank of America",
    signatures: ["date", "description", "amount", "runningbal", "posteddate", "referencenumber", "payee", "address"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      posteddate: "date",
      description: "memo",
      payee: "vendor",
      address: "address",
      amount: "amount",
      runningbal: "keep",
      referencenumber: "keep"
    }
  },
  {
    id: "citi",
    label: "Citibank",
    signatures: ["status", "date", "description", "debit", "credit", "membername"],
    minScore: 4,
    columnOverrides: {
      status: "keep",
      date: "date",
      description: "memo",
      debit: "debit",
      credit: "credit",
      membername: "person",
      cardnumber: "card",
      accountnumber: "account"
    }
  },
  {
    id: "amex",
    label: "American Express",
    signatures: ["date", "description", "cardmember", "account", "amount", "extendeddetails", "appearsonyourstatementas", "address", "citystate", "zipcode", "reference"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      description: "vendor",
      cardmember: "person",
      account: "card",
      amount: "amount",
      extendeddetails: "memo",
      appearsonyourstatementas: "vendor",
      address: "address",
      citystate: "address",
      zipcode: "address",
      zip: "address",
      country: "keep",
      reference: "keep",
      category: "keep"
    }
  },
  {
    id: "capital_one",
    label: "Capital One",
    signatures: ["transactiondate", "posteddate", "cardno", "description", "category", "debit", "credit"],
    minScore: 4,
    columnOverrides: {
      transactiondate: "date",
      posteddate: "date",
      cardno: "card",
      description: "vendor",
      category: "keep",
      debit: "debit",
      credit: "credit",
      accountnumber: "account"
    }
  },
  {
    id: "mercury",
    label: "Mercury Bank",
    signatures: ["dateutc", "description", "amount", "status", "sourceaccount", "bankdescription", "reference", "note", "lastfourdigits", "nameofcardholder", "mercurycategory", "glcode"],
    minScore: 4,
    columnOverrides: {
      dateutc: "date",
      description: "vendor",
      amount: "amount",
      status: "keep",
      sourceaccount: "account",
      bankdescription: "memo",
      reference: "memo",
      note: "memo",
      lastfourdigits: "card",
      nameofcardholder: "person",
      mercurycategory: "keep",
      category: "keep",
      glcode: "keep",
      timestamp: "date",
      currency: "keep"
    }
  },
  {
    id: "brex",
    label: "Brex",
    signatures: ["posteddate", "transactiondate", "merchantname", "merchantcategory", "cardlastfour", "useremail", "firstname", "lastname", "memo", "department", "location", "amount"],
    minScore: 4,
    columnOverrides: {
      posteddate: "date",
      transactiondate: "date",
      merchantname: "vendor",
      vendor: "vendor",
      merchantcategory: "keep",
      cardlastfour: "card",
      useremail: "email",
      firstname: "person",
      lastname: "person",
      cardholder: "person",
      memo: "memo",
      amount: "amount",
      department: "keep",
      location: "address",
      glaccount: "keep"
    }
  },
  {
    id: "qbo",
    label: "QuickBooks Online (QBO)",
    signatures: ["transactiontype", "num", "name", "memodescription", "account", "split", "debit", "credit", "balance", "class", "customer", "vendor", "clr", "adj"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      transactiondate: "date",
      transactiontype: "keep",
      num: "keep",
      name: "vendor",
      payee: "vendor",
      vendor: "vendor",
      supplier: "vendor",
      customer: "client",
      client: "client",
      memodescription: "memo",
      memo: "memo",
      description: "memo",
      account: "keep",
      accountnumber: "account",
      split: "keep",
      class: "keep",
      amount: "amount",
      debit: "debit",
      credit: "credit",
      balance: "keep",
      email: "email",
      phone: "phone",
      address: "address",
      taxid: "taxId",
      ein: "taxId",
      ssn: "taxId"
    }
  },
  {
    id: "xero",
    label: "Xero",
    signatures: ["invoicenumber", "contactname", "description", "accountcode", "taxtype", "total", "debit", "credit", "gross", "net", "reference", "tracking", "bankaccount"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      contactname: "vendor",
      contact: "vendor",
      payee: "vendor",
      description: "memo",
      reference: "memo",
      narrative: "memo",
      bankaccount: "account",
      accountnumber: "account",
      emailaddress: "email",
      taxnumber: "taxId",
      accountcode: "keep",
      taxtype: "keep",
      amount: "amount",
      total: "amount",
      gross: "amount",
      debit: "debit",
      credit: "credit",
      source: "keep"
    }
  },
  {
    id: "gusto",
    label: "Gusto Payroll",
    signatures: ["employee", "employeename", "paydate", "grosspay", "netpay", "ssn", "bankaccount", "routingnumber", "department", "checkdate", "payperiodstart", "regularhours"],
    minScore: 4,
    columnOverrides: {
      employee: "person",
      employeename: "person",
      firstname: "person",
      lastname: "person",
      contractor: "vendor",
      contractorname: "vendor",
      fullname: "person",
      email: "email",
      workemail: "email",
      personalemail: "email",
      ssn: "taxId",
      ein: "taxId",
      tin: "taxId",
      taxid: "taxId",
      bankaccount: "account",
      accountnumber: "account",
      routingnumber: "routing",
      homeaddress: "address",
      address: "address",
      phone: "phone",
      paydate: "date",
      checkdate: "date",
      grosspay: "amount",
      netpay: "amount",
      amount: "amount",
      department: "keep",
      memo: "memo",
      notes: "memo"
    }
  },
  {
    id: "stripe",
    label: "Stripe",
    signatures: ["id", "createdutc", "created", "amount", "currency", "fee", "net", "description", "customeremail", "customerid", "customername", "cardlast4", "reportingcategory", "payoutid"],
    minScore: 4,
    columnOverrides: {
      id: "keep",
      createdutc: "date",
      created: "date",
      availableonutc: "date",
      amount: "amount",
      gross: "amount",
      fee: "keep",
      net: "keep",
      currency: "keep",
      description: "memo",
      customeremail: "email",
      customername: "client",
      customerid: "client",
      cardlast4: "card",
      cardaddressline1: "address",
      cardaddresszip: "address",
      billingaddress: "address",
      reportingcategory: "keep",
      type: "keep",
      status: "keep",
      destination: "account"
    }
  },
  {
    id: "paypal",
    label: "PayPal",
    signatures: ["date", "time", "timezone", "name", "type", "status", "currency", "gross", "fee", "net", "fromemailaddress", "toemailaddress", "transactionid", "shippingaddress", "itemtitle", "subject", "note"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      time: "keep",
      timezone: "keep",
      name: "vendor",
      type: "keep",
      status: "keep",
      currency: "keep",
      gross: "amount",
      fee: "keep",
      net: "keep",
      fromemailaddress: "email",
      toemailaddress: "email",
      shippingaddress: "address",
      addressline1: "address",
      zippostalcode: "address",
      contactphonenumber: "phone",
      itemtitle: "memo",
      subject: "memo",
      note: "memo",
      reference: "memo",
      transactionid: "keep"
    }
  },
  {
    id: "wells_fargo",
    label: "Wells Fargo",
    signatures: ["date", "amount", "description", "checknumber", "status", "runningbalance", "accountnumber", "transactiondescription"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      amount: "amount",
      description: "memo",
      transactiondescription: "memo",
      checknumber: "keep",
      status: "keep",
      runningbalance: "keep",
      accountnumber: "account"
    }
  },
  {
    id: "td_bank",
    label: "TD Bank",
    signatures: ["date", "description", "debit", "credit", "balance", "transactiontype", "accountnumber"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      description: "memo",
      debit: "debit",
      credit: "credit",
      balance: "keep",
      transactiontype: "keep",
      accountnumber: "account"
    }
  },
  {
    id: "relay",
    label: "Relay Financial",
    signatures: ["date", "posteddate", "amount", "description", "payee", "category", "accountname", "checknumber", "memo", "reference", "cardnumber"],
    minScore: 4,
    columnOverrides: {
      date: "date",
      posteddate: "date",
      amount: "amount",
      description: "memo",
      memo: "memo",
      reference: "memo",
      payee: "vendor",
      category: "keep",
      accountname: "account",
      cardnumber: "card",
      checknumber: "keep"
    }
  },
  {
    id: "ramp",
    label: "Ramp",
    signatures: ["transactiondate", "clearingdate", "amount", "merchantname", "merchantcategory", "skcategoryname", "cardholdername", "cardlastfour", "memo", "accountingvendor", "department", "location"],
    minScore: 4,
    columnOverrides: {
      transactiondate: "date",
      clearingdate: "date",
      amount: "amount",
      merchantname: "vendor",
      accountingvendor: "vendor",
      merchantcategory: "keep",
      skcategoryname: "keep",
      cardholdername: "person",
      cardlastfour: "card",
      memo: "memo",
      department: "keep",
      location: "address"
    }
  },
  {
    id: "wise",
    label: "Wise (TransferWise)",
    signatures: ["transferwiseid", "date", "amount", "currency", "description", "paymentreference", "runningbalance", "exchangefrom", "exchangeto", "payername", "payeename", "payeeaccountnumber", "merchant", "totalfees"],
    minScore: 4,
    columnOverrides: {
      transferwiseid: "keep",
      date: "date",
      amount: "amount",
      currency: "keep",
      description: "memo",
      paymentreference: "memo",
      runningbalance: "keep",
      exchangefrom: "keep",
      exchangeto: "keep",
      payername: "client",
      payeename: "vendor",
      payeeaccountnumber: "account",
      merchant: "vendor",
      totalfees: "keep"
    }
  },
  {
    id: "wave",
    label: "Wave Accounting",
    signatures: ["transactionid", "transactiondate", "accountname", "transactiondescription", "transactionlineitemamount", "amount", "customer", "vendor", "accounttype", "balance"],
    minScore: 4,
    columnOverrides: {
      transactionid: "keep",
      transactiondate: "date",
      date: "date",
      accountname: "keep",
      accounttype: "keep",
      transactiondescription: "memo",
      description: "memo",
      notes: "memo",
      transactionlineitemamount: "amount",
      amount: "amount",
      balance: "keep",
      customer: "client",
      vendor: "vendor"
    }
  }
];
function classifyHeaderGeneric(header) {
  const n = normalizeHeader(header);
  if (!n) return "keep";
  if (/(iban)/.test(n)) return "iban";
  if (/(routing|abanumber|^aba$|sortcode|swift|bic)/.test(n)) return "routing";
  if (/(ssn|socialsecurity|ein|itin|^tin$|taxid|federaltax|taxnumber)/.test(n)) return "taxId";
  if (/(cardnumber|cardno|cardnum|lastfour|last4|pan|ccnum|creditcard)/.test(n)) return "card";
  if (/(email|e-mail|mailto)/.test(n)) return "email";
  if (/(phone|telephone|mobile|cell|fax|tel)/.test(n)) return "phone";
  if (/(street|address|addr|citystate|postal|zipcode|^zip$|suite|apt)/.test(n)) return "address";
  if (/(accountnumber|acctnum|acctno|bankaccount|sourceaccount|destaccount|checking|savings|^acct$|accountno|accountid)/.test(n)) return "account";
  if (/(employee|cardmember|cardholder|membername|firstname|lastname|fullname|recipient|contactperson|driver|staff)/.test(n)) return "person";
  if (/(customer|client|buyer|payer|billto|tenant)/.test(n)) return "client";
  if (/(vendor|merchant|supplier|payee|counterparty|beneficiary|company|businessname|store|^name$|appearsonyourstatement)/.test(n)) return "vendor";
  if (/(memo|description|desc|narrative|notes?|comment|detail|extendeddetail|reference|ref$|subject|itemtitle|lineitem|particulars)/.test(n)) return "memo";
  if (/(debit|withdrawal|outflow|expense|spent|charge)/.test(n)) return "debit";
  if (/(credit|deposit|inflow|paymentreceived|received)/.test(n)) return "credit";
  if (/(^amount$|^total$|^net$|^gross$|grosspay|netpay|transactionamount|valueusd|amountusd|sum)/.test(n)) return "amount";
  if (/(date|timestamp|created|posted|posting|paydate)/.test(n)) return "date";
  return "keep";
}
function detectPresetAndRoles(headers, forcedPresetId) {
  const normalized = headers.map(normalizeHeader);
  let chosen = null;
  let bestScore = 0;
  if (forcedPresetId && forcedPresetId !== "generic") {
    chosen = PRESETS.find((p) => p.id === forcedPresetId) ?? null;
    if (chosen) {
      bestScore = chosen.signatures.filter((s) => normalized.includes(s)).length;
    }
  } else if (forcedPresetId !== "generic") {
    const headerSet = new Set(normalized);
    for (const preset of PRESETS) {
      let score = 0;
      for (const sig of preset.signatures) {
        if (headerSet.has(sig)) score++;
      }
      if (preset.id === "mercury" && headerSet.has("mercurycategory")) score += 4;
      if (preset.id === "amex" && headerSet.has("appearsonyourstatementas")) score += 4;
      if (preset.id === "stripe" && headerSet.has("reportingcategory")) score += 4;
      if (preset.id === "paypal" && headerSet.has("fromemailaddress")) score += 4;
      if (preset.id === "qbo" && headerSet.has("memodescription")) score += 3;
      if (preset.id === "gusto" && (headerSet.has("grosspay") || headerSet.has("payperiodstart"))) score += 3;
      if (preset.id === "capital_one" && headerSet.has("cardno")) score += 3;
      if (preset.id === "brex" && headerSet.has("merchantname") && headerSet.has("cardlastfour")) score += 3;
      if (preset.id === "xero" && headerSet.has("contactname") && headerSet.has("accountcode")) score += 3;
      if (preset.id === "bofa" && headerSet.has("runningbal")) score += 3;
      if (preset.id === "chase" && headerSet.has("details") && headerSet.has("postingdate")) score += 3;
      if (preset.id === "citi" && headerSet.has("membername") && headerSet.has("debit")) score += 3;
      if (preset.id === "wise" && (headerSet.has("transferwiseid") || headerSet.has("payeeaccountnumber"))) score += 4;
      if (preset.id === "ramp" && (headerSet.has("skcategoryname") || headerSet.has("accountingvendor") || headerSet.has("cardholdername"))) score += 4;
      if (preset.id === "relay" && headerSet.has("accountname") && headerSet.has("payee")) score += 3;
      if (preset.id === "wells_fargo" && headerSet.has("runningbalance") && headerSet.has("checknumber")) score += 3;
      if (preset.id === "td_bank" && headerSet.has("debit") && headerSet.has("credit") && headerSet.has("balance") && headerSet.has("accountnumber")) score += 3;
      if (preset.id === "wave" && headerSet.has("transactionlineitemamount")) score += 4;
      if (score >= preset.minScore && score > bestScore) {
        bestScore = score;
        chosen = preset;
      }
    }
  }
  const columnRoles = headers.map((h, i) => {
    const norm = normalized[i];
    if (chosen && Object.prototype.hasOwnProperty.call(chosen.columnOverrides, norm)) {
      return chosen.columnOverrides[norm];
    }
    return classifyHeaderGeneric(h);
  });
  if (!chosen) {
    return {
      presetId: "generic",
      presetLabel: "Generic / Custom CSV",
      confidence: "generic",
      score: 0,
      columnRoles
    };
  }
  return {
    presetId: chosen.id,
    presetLabel: chosen.label,
    confidence: bestScore >= 6 ? "high" : "medium",
    score: bestScore,
    columnRoles
  };
}

// src/core/scrubber.ts
function normalizeLookupKey(category, raw) {
  const collapsed = raw.trim().replace(/\s+/g, " ").toLowerCase();
  if (category === "PHONE" || category === "TAXID" || category === "CARD" || category === "ACCT" || category === "ROUTING") {
    const digits = collapsed.replace(/\D/g, "");
    if (digits.length >= 4) return `${category}::d:${digits}`;
  }
  if (category === "IBAN") {
    return `${category}::${collapsed.replace(/\s+/g, "")}`;
  }
  return `${category}::${collapsed}`;
}
var TokenRegistry = class {
  forward = /* @__PURE__ */ new Map();
  // normalized key -> "[CAT_001]"
  reverse = /* @__PURE__ */ new Map();
  // "[CAT_001]" -> canonical original
  knownPhrases = /* @__PURE__ */ new Map();
  // lowercase exact phrase -> "[CAT_001]"
  counters = {
    VENDOR: 0,
    CLIENT: 0,
    PERSON: 0,
    TAXID: 0,
    ACCT: 0,
    IBAN: 0,
    ROUTING: 0,
    CARD: 0,
    EMAIL: 0,
    PHONE: 0,
    ADDR: 0,
    URL: 0,
    CUSTOM: 0
  };
  keepSet = /* @__PURE__ */ new Set();
  hitsByCategory = {};
  constructor(keepList = [], seed) {
    for (const k of keepList) {
      const clean = k.trim().replace(/\s+/g, " ").toLowerCase();
      if (clean.length >= 2) this.keepSet.add(clean);
    }
    if (seed) {
      for (const [token, original] of Object.entries(seed.tokens || {})) {
        const m = token.match(/^\[([A-Z]+)_(\d+)\]$/);
        if (!m) continue;
        const cat = m[1];
        const num = Number.parseInt(m[2], 10);
        if (!(cat in this.counters)) continue;
        this.reverse.set(token, original);
        this.forward.set(normalizeLookupKey(cat, original), token);
        const low = original.trim().replace(/\s+/g, " ").toLowerCase();
        if (low.length >= 3) this.knownPhrases.set(low, token);
        if (num > this.counters[cat]) this.counters[cat] = num;
      }
      if (seed.counters) {
        for (const [cat, val] of Object.entries(seed.counters)) {
          const c = cat;
          if (typeof val === "number" && val > this.counters[c]) {
            this.counters[c] = val;
          }
        }
      }
    }
  }
  isKept(raw) {
    const norm = raw.trim().replace(/\s+/g, " ").toLowerCase();
    if (!norm) return true;
    return this.keepSet.has(norm);
  }
  tokenize(category, rawValue) {
    const trimmed = rawValue.trim();
    if (!trimmed) return rawValue;
    if (this.isKept(trimmed)) return rawValue;
    if (/^\[[A-Z]+_\d{3,}\]$/.test(trimmed)) return rawValue;
    const key = normalizeLookupKey(category, trimmed);
    const existing = this.forward.get(key);
    this.hitsByCategory[category] = (this.hitsByCategory[category] ?? 0) + 1;
    if (existing) return existing;
    this.counters[category] += 1;
    const padded = String(this.counters[category]).padStart(3, "0");
    const token = `[${category}_${padded}]`;
    this.forward.set(key, token);
    this.reverse.set(token, trimmed);
    const low = trimmed.replace(/\s+/g, " ").toLowerCase();
    if ((category === "VENDOR" || category === "CLIENT" || category === "PERSON" || category === "CUSTOM" || category === "EMAIL") && low.length >= 3) {
      this.knownPhrases.set(low, token);
    }
    return token;
  }
  getTokenMap() {
    const out = {};
    for (const [k, v] of this.reverse.entries()) {
      out[k] = v;
    }
    return out;
  }
  getKnownPhrases() {
    return Array.from(this.knownPhrases.entries()).map(([phrase, token]) => ({ phrase, token })).sort((a, b) => b.phrase.length - a.phrase.length);
  }
  getSnapshot() {
    return {
      tokens: this.getTokenMap(),
      counters: { ...this.counters }
    };
  }
  get size() {
    return this.reverse.size;
  }
};
function luhnCheck(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number.parseInt(digits[i], 10);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function isProtectedRange(text, start, end) {
  const prefix = text.slice(Math.max(0, start - 20), start);
  const suffix = text.slice(end, Math.min(text.length, end + 6));
  if (/\[[A-Z_]*$/.test(prefix) && /^[\dA-Z_]*\]/.test(suffix)) {
    return true;
  }
  return false;
}
function scrubFreeText(input, opts) {
  if (!input || !input.trim()) return input;
  const { registry } = opts;
  let out = input;
  if (opts.customRules && opts.customRules.length > 0) {
    const sortedRules = [...opts.customRules].filter((r) => r.term.trim().length >= 2 && !registry.isKept(r.term)).sort((a, b) => b.term.trim().length - a.term.trim().length);
    for (const rule of sortedRules) {
      const cat = rule.category ?? "CUSTOM";
      const term = rule.term.trim();
      const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(term)}(?![A-Za-z0-9])`, "gi");
      out = out.replace(re, (match, offset) => {
        if (isProtectedRange(out, offset, offset + match.length)) return match;
        return registry.tokenize(cat, match);
      });
    }
  }
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (match, offset) => {
    if (isProtectedRange(out, offset, offset + match.length)) return match;
    return registry.tokenize("EMAIL", match);
  });
  if (opts.scrubUrls !== false) {
    out = out.replace(/\b(?:https?:\/\/|www\.)[^\s<>"',;)\]]+/gi, (match, offset) => {
      if (isProtectedRange(out, offset, offset + match.length)) return match;
      return registry.tokenize("URL", match.replace(/[.,;:]+$/, ""));
    });
  }
  out = out.replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?\b/g, (match, offset) => {
    if (isProtectedRange(out, offset, offset + match.length)) return match;
    const compact = match.replace(/\s+/g, "");
    if (compact.length < 15 || compact.length > 34 || !/\d{6,}/.test(compact)) return match;
    return registry.tokenize("IBAN", match);
  });
  out = out.replace(/\b\d{3}-\d{2}-\d{4}\b/g, (match, offset) => {
    if (isProtectedRange(out, offset, offset + match.length)) return match;
    return registry.tokenize("TAXID", match);
  });
  out = out.replace(/\b\d{2}-\d{7}\b/g, (match, offset) => {
    if (isProtectedRange(out, offset, offset + match.length)) return match;
    return registry.tokenize("TAXID", match);
  });
  out = out.replace(/\b(?:SSN|EIN|ITIN|TIN)\s*[:#-]?\s*(?:[Xx*]{2,3}[-\s]?[Xx*]{2}[-\s]?\d{4}|\d{9})\b/gi, (match, offset) => {
    if (isProtectedRange(out, offset, offset + match.length)) return match;
    return registry.tokenize("TAXID", match);
  });
  out = out.replace(/\b(?:routing|rtn|aba)(?:\s*(?:no|num|number|#|:))?\s*[:#-]?\s*(\d{9})\b/gi, (match, num, offset) => {
    if (isProtectedRange(out, offset, offset + match.length)) return match;
    const tok = registry.tokenize("ROUTING", num);
    return match.replace(num, tok);
  });
  out = out.replace(
    /\b(ORIG\s+CO\s+NAME\s*[:=]\s*)([A-Za-z0-9 &.,'’/*-]+?)(?=\s+(?:ORIG\s+ID|DESC\s+DATE|CO\s+ENTRY|SEC|TRACE|EED|IND\s+ID|IND\s+NAME|INDN|CO\s+ID|PPD|CCD|WEB|TRN)|[;,]|$)/gi,
    (match, label, val, offset) => {
      const clean = val.trim();
      if (clean.length < 2 || isProtectedRange(out, offset, offset + match.length) || registry.isKept(clean)) return match;
      return `${label}${registry.tokenize("VENDOR", clean)}`;
    }
  );
  out = out.replace(
    /\b((?:INDN|IND\s+NAME|BENF|BENEFICIARY|BENE)\s*[:=]\s*)([A-Za-z0-9 &.,'’-]+?)(?=\s+(?:CO\s+ID|ORIG\s+ID|PPD|CCD|WEB|SEC|ID|REF|TRN|ACH)|[;,]|$)/gi,
    (match, label, val, offset) => {
      const clean = val.trim();
      if (clean.length < 2 || isProtectedRange(out, offset, offset + match.length) || registry.isKept(clean)) return match;
      return `${label}${registry.tokenize("PERSON", clean)}`;
    }
  );
  out = out.replace(
    /\b((?:CO\s+ID|ORIG\s+ID|IND\s+ID|PPD\s+ID|WEB\s+ID)\s*[:=#]?\s*)([A-Z0-9]{6,15})\b/gi,
    (match, label, val, offset) => {
      if (isProtectedRange(out, offset, offset + match.length)) return match;
      return `${label}${registry.tokenize("TAXID", val)}`;
    }
  );
  out = out.replace(
    /\b(?:card|visa|mastercard|mc|amex|discover)(?:\s+(?:ending\s+in|no\.?|num\.?|number|#))?\s*[:#-]?\s*(\*{2,12}\d{4}|[xX]{2,12}\d{4}|x\d{4}|\d{4}[-\s]\d{4}[-\s]\d{4}[-\s]\d{4})\b/gi,
    (match, num, offset) => {
      if (isProtectedRange(out, offset, offset + match.length)) return match;
      const tok = registry.tokenize("CARD", num);
      return match.replace(num, tok);
    }
  );
  out = out.replace(
    /\b(?:acct|account|checking|savings|chk|sav)(?:\s*(?:no\.?|num\.?|number|ending\s+in|#))?\s*[:#-]?\s*(\*{2,12}\d{3,6}|[xX]{1,12}\d{3,6}|\d{4,17})\b/gi,
    (match, num, offset) => {
      if (isProtectedRange(out, offset, offset + match.length)) return match;
      const tok = registry.tokenize("ACCT", num);
      return match.replace(num, tok);
    }
  );
  out = out.replace(/\b(?:\d[ -]?){13,18}\d\b/g, (match, offset) => {
    if (isProtectedRange(out, offset, offset + match.length)) return match;
    const digits = match.replace(/\D/g, "");
    if (luhnCheck(digits)) {
      return registry.tokenize("CARD", match);
    }
    return match;
  });
  out = out.replace(
    /(?<![A-Za-z0-9$\[])(?:\+?1[-.\s]?)?(?:\(\d{3}\)[-.\s]?\d{3}[-.\s]\d{4}|\d{3}[-.\s]\d{3}[-.\s]\d{4})(?![A-Za-z0-9\]])/g,
    (match, offset) => {
      if (isProtectedRange(out, offset, offset + match.length)) return match;
      if (/^\d{4}[-/.]/.test(match)) return match;
      return registry.tokenize("PHONE", match);
    }
  );
  if (opts.scrubAddresses !== false) {
    out = out.replace(
      /\b\d{1,6}\s+(?:[A-Z][A-Za-z0-9.'-]+\s+){1,4}(?:Street|St\.?|Avenue|Ave\.?|Boulevard|Blvd\.?|Road|Rd\.?|Drive|Dr\.?|Lane|Ln\.?|Way|Court|Ct\.?|Circle|Cir\.?|Parkway|Pkwy\.?|Place|Pl\.?|Square|Sq\.?|Trail|Trl\.?|Highway|Hwy\.?)(?:[,\s]+(?:Suite|Ste\.?|Apt\.?|Unit|#)\s*[A-Za-z0-9-]+)?(?:[,\s]+[A-Z][A-Za-z .'-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?)?\b/g,
      (match, offset) => {
        if (isProtectedRange(out, offset, offset + match.length)) return match;
        return registry.tokenize("ADDR", match);
      }
    );
    out = out.replace(
      /\bP\.?\s*O\.?\s*Box\s+\d{1,8}(?:[,\s]+[A-Z][A-Za-z .'-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?)?\b/gi,
      (match, offset) => {
        if (isProtectedRange(out, offset, offset + match.length)) return match;
        return registry.tokenize("ADDR", match);
      }
    );
  }
  if (opts.scrubKnownEntities !== false) {
    for (const { phrase, token } of registry.getKnownPhrases()) {
      if (phrase.length < 4) continue;
      if (registry.isKept(phrase)) continue;
      if (!out.toLowerCase().includes(phrase)) continue;
      const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(phrase)}(?![A-Za-z0-9])`, "gi");
      out = out.replace(re, (match, offset) => {
        if (isProtectedRange(out, offset, offset + match.length)) return match;
        return token;
      });
    }
  }
  return out;
}

// src/core/engine.ts
function parseAmountToCents(raw) {
  if (!raw) return null;
  let s = raw.trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (/\bDR\b$/i.test(s)) {
    negative = true;
    s = s.replace(/\s*DR$/i, "").trim();
  } else if (/\bCR\b$/i.test(s)) {
    s = s.replace(/\s*CR$/i, "").trim();
  }
  s = s.replace(/^([+-])\s*/, (_, sign) => {
    if (sign === "-") negative = !negative;
    return "";
  });
  s = s.replace(/[$€£¥\s,]/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  const cents = Math.round(num * 100);
  return negative ? -cents : cents;
}
function computeMoneyStats(rows, roles) {
  const amountCols = roles.map((r, i) => r === "amount" ? i : -1).filter((i) => i >= 0);
  const debitCols = roles.map((r, i) => r === "debit" ? i : -1).filter((i) => i >= 0);
  const creditCols = roles.map((r, i) => r === "credit" ? i : -1).filter((i) => i >= 0);
  const hasAmountColumns = amountCols.length > 0 || debitCols.length > 0 || creditCols.length > 0;
  let numericCells = 0;
  let inflowCents = 0;
  let outflowCents = 0;
  for (const row of rows) {
    if (amountCols.length > 0) {
      const c = parseAmountToCents(row[amountCols[0]] ?? "");
      if (c !== null) {
        numericCells++;
        if (c >= 0) inflowCents += c;
        else outflowCents += Math.abs(c);
      }
    }
    if (debitCols.length > 0) {
      const d = parseAmountToCents(row[debitCols[0]] ?? "");
      if (d !== null && d !== 0) {
        numericCells++;
        outflowCents += Math.abs(d);
      }
    }
    if (creditCols.length > 0) {
      const cr = parseAmountToCents(row[creditCols[0]] ?? "");
      if (cr !== null && cr !== 0) {
        numericCells++;
        inflowCents += Math.abs(cr);
      }
    }
  }
  return {
    hasAmountColumns,
    stats: {
      rowCount: rows.length,
      numericCells,
      inflowCents,
      outflowCents,
      netCents: inflowCents - outflowCents
    }
  };
}
function buildReconciliation(beforeRows, afterRows, roles) {
  const b = computeMoneyStats(beforeRows, roles);
  const a = computeMoneyStats(afterRows, roles);
  const deltaCents = a.stats.netCents - b.stats.netCents;
  const reconciled = b.stats.rowCount === a.stats.rowCount && b.stats.inflowCents === a.stats.inflowCents && b.stats.outflowCents === a.stats.outflowCents && deltaCents === 0;
  return {
    hasAmountColumns: b.hasAmountColumns,
    rowCountBefore: b.stats.rowCount,
    rowCountAfter: a.stats.rowCount,
    inflowBefore: b.stats.inflowCents / 100,
    inflowAfter: a.stats.inflowCents / 100,
    outflowBefore: b.stats.outflowCents / 100,
    outflowAfter: a.stats.outflowCents / 100,
    netBefore: b.stats.netCents / 100,
    netAfter: a.stats.netCents / 100,
    deltaCents,
    reconciled
  };
}
function cloakCsvDataset(csvText, options = {}) {
  const fileName = options.fileName || "transactions.csv";
  const appVersion = options.appVersion || "0.2.1";
  const parsed = parseCsv(csvText);
  const preset = detectPresetAndRoles(parsed.headers, options.forcedPresetId);
  const columnRoles = preset.columnRoles.map((role, idx) => {
    if (options.columnRoleOverrides && idx in options.columnRoleOverrides) {
      return options.columnRoleOverrides[idx];
    }
    return role;
  });
  const registry = new TokenRegistry(options.keepList ?? [], options.seedRegistry);
  const scrubMemos = options.scrubMemos !== false;
  const customRules = options.customRules ?? [];
  const maskedRows = parsed.rows.map((row) => [...row]);
  let totalCellsModified = 0;
  let memoScrubbedCells = 0;
  for (let r = 0; r < parsed.rows.length; r++) {
    const row = parsed.rows[r];
    for (let c = 0; c < parsed.headers.length; c++) {
      const role = columnRoles[c] ?? "keep";
      const prefix = ROLE_PREFIX[role];
      if (!prefix) continue;
      const originalCell = row[c] ?? "";
      if (!originalCell.trim()) continue;
      const maskedCell = registry.tokenize(prefix, originalCell);
      maskedRows[r][c] = maskedCell;
      if (maskedCell !== originalCell) totalCellsModified++;
    }
  }
  if (scrubMemos) {
    for (let r = 0; r < parsed.rows.length; r++) {
      const row = parsed.rows[r];
      for (let c = 0; c < parsed.headers.length; c++) {
        if (columnRoles[c] !== "memo") continue;
        const originalCell = row[c] ?? "";
        if (!originalCell.trim()) continue;
        const scrubbed = scrubFreeText(originalCell, {
          registry,
          customRules,
          scrubKnownEntities: options.scrubKnownEntities,
          scrubUrls: options.scrubUrls,
          scrubAddresses: options.scrubAddresses
        });
        maskedRows[r][c] = scrubbed;
        if (scrubbed !== originalCell) {
          totalCellsModified++;
          memoScrubbedCells++;
        }
      }
    }
  }
  const reconciliation = buildReconciliation(parsed.rows, maskedRows, columnRoles);
  const safeCsv = serializeCsv(parsed.headers, maskedRows, {
    delimiter: ",",
    lineEnding: "\n",
    includeBom: false,
    neutralizeFormulas: options.neutralizeFormulas ?? false
  });
  const maxExport = options.maxExportRows === void 0 ? null : options.maxExportRows;
  const truncatedByTier = maxExport !== null && maskedRows.length > maxExport;
  const exportRows = truncatedByTier ? maskedRows.slice(0, maxExport) : maskedRows;
  const exportCsv = truncatedByTier ? serializeCsv(parsed.headers, exportRows, {
    delimiter: ",",
    lineEnding: "\n",
    includeBom: false,
    neutralizeFormulas: options.neutralizeFormulas ?? false
  }) : safeCsv;
  const tokenMap = registry.getTokenMap();
  const categoryCounts = {};
  for (const tok of Object.keys(tokenMap)) {
    const m = tok.match(/^\[([A-Z]+)_\d+\]$/);
    if (!m) continue;
    const cat = m[1];
    categoryCounts[cat] = (categoryCounts[cat] ?? 0) + 1;
  }
  const tokenMapDoc = {
    format: "csvcloak-token-map",
    v: 1,
    appVersion,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    fileName,
    presetId: preset.presetId,
    rowCount: parsed.rows.length,
    tokenCount: registry.size,
    categoryCounts,
    tokens: tokenMap,
    counters: registry.getSnapshot().counters,
    reconciliation,
    note: "Keep this file LOCAL ONLY \u2014 never paste or upload it to any AI tool. Load it inside CSVCloak Re-Hydrate tab or CLI to restore AI output."
  };
  return {
    fileName,
    hadBom: parsed.hadBom,
    delimiter: parsed.delimiter,
    detectedLineEnding: parsed.detectedLineEnding,
    headers: parsed.headers,
    preset,
    columnRoles,
    originalRows: parsed.rows,
    maskedRows,
    safeCsv,
    exportCsv,
    exportedRowCount: exportRows.length,
    truncatedByTier,
    tokenMapDoc,
    tokenMapJson: JSON.stringify(tokenMapDoc, null, 2),
    registrySnapshot: registry.getSnapshot(),
    reconciliation,
    stats: {
      totalRows: parsed.rows.length,
      totalCellsModified,
      uniqueTokens: registry.size,
      memoScrubbedCells,
      categoryHits: { ...registry.hitsByCategory }
    }
  };
}
function buildAiPromptPackage(safeCsv, taskInstruction) {
  const instruction = taskInstruction && taskInstruction.trim() || "Categorize each transaction into standard Schedule C / small-business chart of accounts categories, flag potential anomalies or duplicate charges, and return a clean summary table plus CSV with an added Category column.";
  return [
    "IMPORTANT FORMATTING RULES:",
    "- The CSV below has been locally anonymized. Placeholders like [VENDOR_001], [CLIENT_001], [PERSON_001], [ACCT_001], [TAXID_001], [EMAIL_001], [PHONE_001], [ADDR_001] represent real entities.",
    "- PRESERVE every bracketed token EXACTLY as written (including brackets, uppercase letters, underscores, and digits). Do NOT rename, shorten, paraphrase, or invent new tokens.",
    "- Keep all dollar amounts, debit/credit signs, and dates untouched.",
    "",
    `TASK: ${instruction}`,
    "",
    "```csv",
    safeCsv.trimEnd(),
    "```"
  ].join("\n");
}
function formatCurrency(amount) {
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return amount < 0 ? `-$${formatted}` : `$${formatted}`;
}

// src/core/cryptoVault.ts
var DEFAULT_ITERATIONS = 21e4;
var encoder = new TextEncoder();
var decoder = new TextDecoder();
function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
function base64ToBytes(b64) {
  const binary = atob(b64.trim());
  const buf = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
async function deriveAesKey(passphrase, salt, iterations, usage) {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256"
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usage
  );
}
function isEncryptedMapEnvelope(raw) {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw;
  return obj.format === "csvcloak-encrypted-map" && obj.v === 1 && obj.alg === "AES-256-GCM" && typeof obj.salt === "string" && typeof obj.iv === "string" && typeof obj.ciphertext === "string" && typeof obj.iterations === "number";
}
async function encryptTokenMapJson(plaintextJson, passphrase, tokenCount, iterations = DEFAULT_ITERATIONS) {
  if (!passphrase || passphrase.length < 6) {
    throw new Error("Passphrase must be at least 6 characters.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const key = await deriveAesKey(passphrase, salt, iterations, ["encrypt"]);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(plaintextJson)
  );
  return {
    format: "csvcloak-encrypted-map",
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iterations,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
    tokenCount,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
async function decryptTokenMapJson(envelope, passphrase) {
  if (!passphrase) {
    throw new Error("Passphrase is required to decrypt this token map.");
  }
  if (!isEncryptedMapEnvelope(envelope)) {
    throw new Error("Invalid encrypted token map format.");
  }
  if (envelope.iterations < 1e4 || envelope.iterations > 2e6) {
    throw new Error("Unsupported PBKDF2 iteration count in encrypted map.");
  }
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const key = await deriveAesKey(passphrase, salt, envelope.iterations, ["decrypt"]);
  try {
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      key,
      ciphertext
    );
    return decoder.decode(plainBuf);
  } catch {
    throw new Error("Decryption failed \u2014 check your passphrase or ensure the vault JSON was not modified.");
  }
}

// src/core/rehydrator.ts
function parsePlaintextTokenMap(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Token Map JSON is not valid JSON.");
  }
  if (isEncryptedMapEnvelope(parsed)) {
    throw new Error("ENCRYPTED_MAP");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Token Map JSON must be an object.");
  }
  const obj = parsed;
  const rawTokens = obj.format === "csvcloak-token-map" && obj.tokens && typeof obj.tokens === "object" ? obj.tokens : obj;
  const tokens = {};
  for (const [k, v] of Object.entries(rawTokens)) {
    if (/^\[[A-Z]+_\d{1,}\]$/.test(k.trim()) && typeof v === "string") {
      tokens[k.trim()] = v;
    }
  }
  const count = Object.keys(tokens).length;
  if (count === 0) {
    throw new Error("No CSVCloak tokens (e.g. [VENDOR_001]) were found in this Token Map JSON.");
  }
  return {
    tokens,
    tokenCount: count,
    fileName: typeof obj.fileName === "string" ? obj.fileName : void 0
  };
}
var KNOWN_PREFIXES = "VENDOR|CLIENT|PERSON|TAXID|ACCT|IBAN|ROUTING|CARD|EMAIL|PHONE|ADDR|URL|CUSTOM";
var TOKEN_PATTERN = new RegExp(`\\[(?:${KNOWN_PREFIXES})[_\\-\\s]\\d{1,6}\\]`, "gi");
function rehydrateText(aiOutput, tokens, options = {}) {
  const canonicalLookup = /* @__PURE__ */ new Map();
  for (const [k, v] of Object.entries(tokens)) {
    canonicalLookup.set(k.toUpperCase(), { canonical: k, value: v });
  }
  const maxLimit = options.maxUniqueTokens === void 0 ? null : options.maxUniqueTokens;
  const restoredUnique = /* @__PURE__ */ new Set();
  const unmatchedSet = /* @__PURE__ */ new Set();
  const segments = [];
  let restoredCount = 0;
  let truncatedByTier = false;
  let cursor = 0;
  let restoredText = "";
  TOKEN_PATTERN.lastIndex = 0;
  let match;
  while ((match = TOKEN_PATTERN.exec(aiOutput)) !== null) {
    const start = match.index;
    const rawTok = match[0];
    if (start > cursor) {
      const plain = aiOutput.slice(cursor, start);
      segments.push({ type: "text", text: plain });
      restoredText += plain;
    }
    let found = canonicalLookup.get(rawTok.toUpperCase());
    if (!found) {
      const normalized = rawTok.toUpperCase().replace(/[-\s]+/g, "_");
      found = canonicalLookup.get(normalized);
    }
    if (found) {
      const canRestore = maxLimit === null || restoredUnique.has(found.canonical) || restoredUnique.size < maxLimit;
      if (canRestore) {
        restoredUnique.add(found.canonical);
        restoredCount++;
        segments.push({ type: "restored", text: found.value, token: rawTok });
        restoredText += found.value;
      } else {
        truncatedByTier = true;
        segments.push({ type: "unmatched", text: rawTok, token: rawTok });
        restoredText += rawTok;
      }
    } else {
      unmatchedSet.add(rawTok);
      segments.push({ type: "unmatched", text: rawTok, token: rawTok });
      restoredText += rawTok;
    }
    cursor = start + rawTok.length;
  }
  if (cursor < aiOutput.length) {
    const tail = aiOutput.slice(cursor);
    segments.push({ type: "text", text: tail });
    restoredText += tail;
  }
  return {
    restoredText,
    segments,
    restoredCount,
    uniqueRestoredCount: restoredUnique.size,
    unmatchedTokens: Array.from(unmatchedSet),
    truncatedByTier,
    maxFreeTokens: maxLimit
  };
}

// src/core/sample.ts
var SAMPLE_QBO_CSV = `\uFEFFDate,Transaction Type,Num,Name,Memo/Description,Account,Split,Debit,Credit,Balance
2026-12-01,Expense,1041,Acme Cloud Consulting LLC,"ACH payment to Acme Cloud Consulting LLC - contact billing@acme-example.com or 415-555-0142, ref acct ****4821",Business Checking,Software & Hosting,1850.00,,48150.00
2026-12-02,Expense,1042,Northstar Legal LLP,"Retainer inv #2026-19 EIN 99-0012345 mail 123 Market Street Suite 400, San Francisco, CA 94105",Business Checking,Legal & Professional,3200.00,,44950.00
2026-12-03,Invoice,INV-88,Bluebird Bakery Inc,"Monthly bookkeeping retainer from accounts@bluebird.example - routing 021000021",Business Checking,Consulting Income,,4500.00,49450.00
2026-12-04,Expense,1043,Jordan Rivera,"1099 Design contractor SSN 900-12-3456 call (206) 555-0199
Deliverable: Q4 brand assets",Business Checking,Contract Labor,1400.00,,48050.00
2026-12-05,Expense,1044,Acme Cloud Consulting LLC,"Recurring cloud retainer https://portal.acme-example.com/inv/882 - Visa ending in ****9012",Business Checking,Software & Hosting,1850.00,,46200.00
2026-12-07,Expense,1045,AWS,"Cloud compute hosting - Dec 2026",Business Checking,Software & Hosting,612.45,,45587.55
2026-12-08,Invoice,INV-89,Redwood Dental Group,"Year-end close prep, Sarah Kim (sarah@redwood.example) approved $2,750.00",Business Checking,Consulting Income,,2750.00,48337.55
2026-12-10,Expense,1046,Jordan Rivera,"Follow-up UX sprint for Redwood Dental Group portal",Business Checking,Contract Labor,950.00,,47387.55
2026-12-11,Expense,1047,Harbor Freight Logistics,"International wire IBAN DE89 3704 0044 0532 0130 00 - shipment #77",Business Checking,Shipping & Freight,780.25,,46607.30
2026-12-12,Deposit,DEP-12,Bluebird Bakery Inc,"Bonus audit fee paid via Bluebird Bakery Inc check",Business Checking,Consulting Income,,1250.00,47857.30
`;
var SAMPLE_AI_RESPONSE = `Here is your categorized Schedule C summary (all tokens preserved verbatim):

| Date | Entity | Proposed Category | Flow | Amount |
| --- | --- | --- | --- | ---: |
| 2026-12-01 | [VENDOR_001] | Software & Cloud Subscriptions | Outflow | $1,850.00 |
| 2026-12-02 | [VENDOR_002] | Legal & Professional Services | Outflow | $3,200.00 |
| 2026-12-03 | [VENDOR_003] | Gross Receipts / Bookkeeping | Inflow | $4,500.00 |
| 2026-12-04 | [VENDOR_004] | Contract Labor (Track for 1099-NEC!) | Outflow | $1,400.00 |
| 2026-12-05 | [VENDOR_001] | Software & Cloud Subscriptions | Outflow | $1,850.00 |
| 2026-12-08 | [VENDOR_006] | Gross Receipts / Advisory | Inflow | $2,750.00 |
| 2026-12-10 | [VENDOR_004] | Contract Labor (Cumulative $2,350 >= $2,000!) | Outflow | $950.00 |

### Key Insights
1. **[VENDOR_004]** crossed the 2026 $2,000 1099-NEC threshold ($1,400 + $950 = **$2,350.00**). Collect a W-9 before Feb 1, 2027.
2. **[VENDOR_001]** billed identically on Dec 1 and Dec 5 \u2014 verify whether duplicate invoice.
3. Unmatched demo check: [VENDOR_999] was hallucinated by the AI model so you can see how CSVCloak flags unknown tokens!
`;
export {
  PRESETS,
  ROLE_LABELS,
  ROLE_PREFIX,
  SAMPLE_AI_RESPONSE,
  SAMPLE_QBO_CSV,
  TokenRegistry,
  buildAiPromptPackage,
  buildReconciliation,
  buildZip,
  classifyHeaderGeneric,
  cloakCsvDataset,
  crc32,
  decryptTokenMapJson,
  detectPresetAndRoles,
  encryptTokenMapJson,
  formatCurrency,
  isEncryptedMapEnvelope,
  luhnCheck,
  normalizeHeader,
  parseAmountToCents,
  parseCsv,
  parsePlaintextTokenMap,
  rehydrateText,
  scrubFreeText,
  serializeCsv
};
