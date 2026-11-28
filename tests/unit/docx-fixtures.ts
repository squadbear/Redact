// Hand-written DOCX fixtures for features the generated corpus does not cover (fields, content controls,
// mc:AlternateContent, people.xml, custom/app properties, docVars, attached-template paths, thumbnails, customXml,
// hidden text, smart tags, move revisions, deleted table rows, nested tables, watermarks, non-"w" prefixes).
// Built with fflate.zipSync (independent of our own ZIP writer). Pure TS.

import { strToU8, zipSync } from "fflate";

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" mc:Ignorable="w15"';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const R = (t: string, rPr = "") =>
  `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const P = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`;
const AUTH = (id: number, who: string) => `w:id="${id}" w:author="${who}" w:date="2024-03-01T10:00:00Z"`;

export type FixtureStory =
  | "body"
  | "header"
  | "footer"
  | "footnotes"
  | "endnotes"
  | "comments"
  | "fields"
  | "links"
  | "alt"
  | "metadata";

export interface TortureFixture {
  bytes: Uint8Array;
  /** PII strings and the story they must be extracted into. */
  pii: { text: string; story: FixtureStory; label: string }[];
  /** Strings that must be absent from every XML part after rewriting (incl. scrubbed-only values). */
  mustVanish: string[];
  /** Non-PII strings that must survive a rewrite. */
  keep: string[];
}

function textbox(content: string): string {
  return `<w:txbxContent>${content}</w:txbxContent>`;
}

export function buildTortureDocx(): TortureFixture {
  const tbContent = P(R("Tel. "), R("600 100 200"), R(" – "), R("Jan Wiśniewski", "<w:b/>"));
  const altContent = `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:docPr id="5" name="Text Box 5"/><a:graphic><a:graphicData><wps:wsp><wps:txbx>${textbox(tbContent)}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape id="tb5" o:spid="_x0000_s1" alt="Notatka Jana Wiśniewskiego"><v:textbox>${textbox(tbContent)}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  // a fallback that is NOT a copy of its choice (old revision of the text box): must be dropped on rewrite
  const altMismatch = `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:inline><wp:docPr id="6" name="Text Box 6"/><a:graphic><a:graphicData><wps:wsp><wps:txbx>${textbox(P(R("Notatka bieżąca")))}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape id="tb6"><v:textbox>${textbox(P(R("Notatka: Jan Wiśniewski, stara wersja")))}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  const image = `<w:r><w:drawing><wp:inline><wp:extent cx="100" cy="100"/><wp:docPr id="7" name="skan_dowodu_Wisniewski.jpg" descr="Podpis Jana Wiśniewskiego"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="skan_dowodu_Wisniewski.jpg" descr="Podpis Jana Wiśniewskiego"/></pic:nvPicPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const cell = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
  const nested = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell(P(R("IBAN "), R("PL61 1090 1014 0000 0712 1981 2874")))}</w:tr></w:tbl>`;
  const table =
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
    `<w:tr>${cell(P(R("Strona", "<w:b/>")))}${cell(P(R("Rachunek", "<w:b/>")))}</w:tr>` +
    `<w:tr>${cell(P(R("Maria "), R("Zielińska")))}${cell(nested + P())}</w:tr>` +
    `<w:tr><w:trPr><w:del ${AUTH(40, "Piotr Zając")}/></w:trPr>${cell(P(`<w:del ${AUTH(41, "Piotr Zając")}><w:r><w:delText>Ewa Malinowska</w:delText></w:r></w:del>`))}${cell(P(`<w:del ${AUTH(42, "Piotr Zając")}><w:r><w:delText>świadek</w:delText></w:r></w:del>`))}</w:tr>` +
    `</w:tbl>`;

  const body = [
    // split runs + hyperlink wrapper + bold/italic
    P(
      R("Klient: "),
      R("Mar", "<w:b/>"),
      `<w:hyperlink r:id="rIdL1" w:tooltip="Profil Marii Zielińskiej"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>ia Zie</w:t></w:r></w:hyperlink>`,
      R("lińska", "<w:i/>"),
      R(", ur. "),
      R("12.05.1985"),
      R("."),
    ),
    // XML entities in text
    P(
      R("Pełnomocnik: Kancelaria "),
      R("Nowak &amp; Wspólnicy"),
      R(" sp.k., adres "),
      R("ul. Lipowa 7, 00-001 Warszawa"),
      R("."),
    ),
    // complex HYPERLINK field, instruction split over two w:instrText; plus a PAGE field (not PII)
    P(
      R("Kontakt: "),
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
      '<w:r><w:instrText xml:space="preserve"> HYPERLINK "mailto:maria.</w:instrText></w:r>',
      '<w:r><w:instrText xml:space="preserve">zielinska@example.pl" </w:instrText></w:r>',
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
      R("napisz do nas"),
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      R(" (strona "),
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>',
      R("1"),
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>',
      R(")"),
    ),
    // simple field with URL holding a name
    `<w:p><w:r><w:t xml:space="preserve">Akta: </w:t></w:r><w:fldSimple w:instr=" HYPERLINK &quot;https://crm.example.pl/klient/zielinska-maria&quot; ">${R("profil")}</w:fldSimple></w:p>`,
    // content control (block sdt), alias must not leak into text
    `<w:sdt><w:sdtPr><w:alias w:val="PESEL klienta"/><w:tag w:val="pesel"/></w:sdtPr><w:sdtContent>${P(R("PESEL: "), R("85051212345"))}</w:sdtContent></w:sdt>`,
    // tab, break, carriage return, symbol, non-breaking hyphen inside a surname
    P(
      R("Druga strona:"),
      "<w:r><w:tab/></w:r>",
      R("Anna Kowalska"),
      "<w:r><w:noBreakHyphen/></w:r>",
      R("Nowak"),
      "<w:r><w:br/></w:r>",
      R("zam. Kraków"),
      '<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>',
      "<w:r><w:cr/></w:r>",
      R("koniec"),
    ),
    // tracked changes: deletion+insertion touching, move from/to, formatting change, deleted paragraph mark
    P(
      R("Świadek: "),
      `<w:del ${AUTH(10, "Piotr Zając")}><w:r><w:delText>Krzysztof Lewandowski</w:delText></w:r></w:del>`,
      `<w:ins ${AUTH(11, "Piotr Zając")}><w:r><w:t>Tomasz Lewandowski</w:t></w:r></w:ins>`,
      R("."),
    ),
    `<w:p><w:pPr><w:rPr><w:del ${AUTH(12, "Katarzyna Wójcik")}/></w:rPr></w:pPr>${R("Akapit z usuniętym znakiem końca.")}</w:p>`,
    P(`<w:moveFrom ${AUTH(13, "Katarzyna Wójcik")}><w:r><w:t>Przeniesione: Piotr Zając</w:t></w:r></w:moveFrom>`),
    P(
      `<w:r><w:rPr><w:b/><w:rPrChange ${AUTH(14, "Katarzyna Wójcik")}><w:rPr/></w:rPrChange></w:rPr><w:t>Pogrubione przez recenzenta</w:t></w:r>`,
    ),
    P(`<w:moveTo ${AUTH(15, "Katarzyna Wójcik")}><w:r><w:t>Przeniesione: Piotr Zając</w:t></w:r></w:moveTo>`),
    // comment anchored on a name
    P(
      R("Sprawdzić: "),
      '<w:commentRangeStart w:id="1"/>',
      R("Jan Wiśniewski"),
      '<w:commentRangeEnd w:id="1"/>',
      '<w:r><w:commentReference w:id="1"/></w:r>',
      R("."),
    ),
    // footnote / endnote references
    P(
      R("Pismo"),
      '<w:r><w:footnoteReference w:id="1"/></w:r>',
      R(" i notatka"),
      '<w:r><w:endnoteReference w:id="1"/></w:r>',
      R("."),
    ),
    // text boxes (choice/fallback copies, and a mismatching fallback), image alt text
    P(altContent, altMismatch, image),
    table,
    // hidden text, smart tag with attribute values, permission range with a user name
    P(R("Ukryte: "), R("PESEL 90090912345", "<w:vanish/>")),
    `<w:p><w:permStart w:id="1" w:ed="KANCELARIA\\kwojcik"/><w:smartTag w:uri="urn:schemas-microsoft-com:office:smarttags" w:element="PersonName"><w:smartTagPr><w:attr w:name="FirstName" w:val="Maria"/><w:attr w:name="LastName" w:val="Zielińska"/></w:smartTagPr>${R("Maria Zielińska")}</w:smartTag><w:permEnd w:id="1"/></w:p>`,
    `<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:headerReference w:type="first" r:id="rIdH2"/><w:footerReference w:type="default" r:id="rIdF1"/><w:titlePg/></w:sectPr>`,
  ].join("");

  const document = `${DECL}<w:document ${W}><w:body>${body}</w:body></w:document>`;
  const header1 = `${DECL}<w:hdr ${W}>${P(R("Kancelaria Nowak &amp; Wspólnicy"))}${P(`<w:r><w:pict><v:shape id="wm" type="#_x0000_t136"><v:textpath style="font-family:Calibri" string="KOPIA – Maria Zielińska"/></v:shape></w:pict></w:r>`)}</w:hdr>`;
  const header2 = `${DECL}<w:hdr ${W}>${P(R("Sygn. akt "), R("I C 123/24"))}</w:hdr>`;
  const footer1 = `${DECL}<w:ftr ${W}>${P(R("tel. "), R("22 111 22 33"))}</w:ftr>`;
  const footnotes = `${DECL}<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${R(" Zob. pismo ")}${R("Marii Zielińskiej")}${R(" z dnia 1 marca 2024 r.")}</w:p></w:footnote></w:footnotes>`;
  const endnotes = `${DECL}<w:endnotes ${W}><w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r>${R(" Pełnomocnik: adw. ")}${R("Tomasz Lewandowski")}</w:p></w:endnote></w:endnotes>`;
  const comments = `${DECL}<w:comments ${W}><w:comment w:id="1" w:author="Katarzyna Wójcik" w:initials="KW" w:date="2024-03-01T10:00:00Z"><w:p><w:r><w:annotationRef/></w:r>${R("Sprawdzić adres: ")}${R("ul. Słoneczna 3, 30-001 Kraków")}</w:p></w:comment></w:comments>`;
  const commentsExt = `${DECL}<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><w15:commentEx w15:paraId="00000001" w15:done="0"/></w15:commentsEx>`;
  const people = `${DECL}<w15:people ${W}><w15:person w15:author="Katarzyna Wójcik"><w15:presenceInfo w15:providerId="AD" w15:userId="S::katarzyna.wojcik@kancelaria.example::1b2c3d4e"/></w15:person><w15:person w15:author="Piotr Zając"><w15:presenceInfo w15:providerId="None" w15:userId="Piotr Zając"/></w15:person></w15:people>`;
  const settings = `${DECL}<w:settings ${W}><w:attachedTemplate r:id="rIdT1"/><w:trackRevisions/><w:docVars><w:docVar w:name="klient" w:val="Zielińska Maria"/></w:docVars></w:settings>`;
  const styles = `${DECL}<w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`;
  const core = `${DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Pozew – Zielińska</dc:title><dc:subject>Sprawa I C 123/24</dc:subject><dc:creator>Katarzyna Wójcik</dc:creator><cp:keywords>Zielińska; pozew</cp:keywords><cp:lastModifiedBy>Piotr Zając</cp:lastModifiedBy><cp:revision>7</cp:revision><dcterms:created xsi:type="dcterms:W3CDTF">2024-03-01T10:00:00Z</dcterms:created></cp:coreProperties>`;
  const app = `${DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Template>Kancelaria.dotm</Template><Pages>1</Pages><Words>120</Words><Company>Nowak &amp; Wspólnicy</Company><Manager>Jan Wiśniewski</Manager><Application>Microsoft Office Word</Application></Properties>`;
  const custom = `${DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Klient"><vt:lpwstr>Maria Zielińska</vt:lpwstr></property><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="Liczba stron"><vt:i4>3</vt:i4></property></Properties>`;
  const customXml = `${DECL}<sprawa xmlns="urn:example:sprawa"><klient><imie>Maria</imie><nazwisko>Zielińska</nazwisko></klient><sygnatura>I C 123/24</sygnatura></sprawa>`;
  const customXmlProps = `${DECL}<ds:datastoreItem ds:itemID="{11111111-2222-3333-4444-555555555555}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>`;

  const ct =
    `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
    `<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` +
    `<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>` +
    `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` +
    `<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>` +
    `<Override PartName="/word/endnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"/>` +
    `<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>` +
    `<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>` +
    `<Override PartName="/word/people.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    `<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>` +
    `<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>` +
    `</Types>`;
  const rel = (id: string, type: string, target: string, ext = false) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${ext ? ' TargetMode="External"' : ""}/>`;
  const rels = (...r: string[]) =>
    `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join("")}</Relationships>`;
  const pkgRels = rels(
    rel("rId1", "officeDocument", "word/document.xml"),
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
    rel("rId3", "extended-properties", "docProps/app.xml"),
    rel("rId4", "custom-properties", "docProps/custom.xml"),
    '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/>',
  );
  const docRels = rels(
    rel("rIdS", "styles", "styles.xml"),
    rel("rIdSet", "settings", "settings.xml"),
    rel("rIdH1", "header", "header1.xml"),
    rel("rIdH2", "header", "header2.xml"),
    rel("rIdF1", "footer", "footer1.xml"),
    rel("rIdFn", "footnotes", "footnotes.xml"),
    rel("rIdEn", "endnotes", "endnotes.xml"),
    rel("rIdC", "comments", "comments.xml"),
    '<Relationship Id="rIdCx" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>',
    '<Relationship Id="rIdP" Type="http://schemas.microsoft.com/office/2011/relationships/people" Target="people.xml"/>',
    rel("rIdL1", "hyperlink", "mailto:maria.zielinska@example.pl?subject=Sprawa%20Zieli%C5%84ska", true),
    rel("rIdX", "customXml", "../customXml/item1.xml"),
  );
  const settingsRels = rels(
    rel(
      "rIdT1",
      "attachedTemplate",
      "file:///C:/Users/kwojcik/AppData/Roaming/Microsoft/Templates/Kancelaria.dotm",
      true,
    ),
  );
  const customXmlRels = rels(rel("rId1", "customXmlProps", "itemProps1.xml"));

  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(ct),
    "_rels/.rels": strToU8(pkgRels),
    "word/document.xml": strToU8(document),
    "word/_rels/document.xml.rels": strToU8(docRels),
    "word/styles.xml": strToU8(styles),
    "word/settings.xml": strToU8(settings),
    "word/_rels/settings.xml.rels": strToU8(settingsRels),
    "word/header1.xml": strToU8(header1),
    "word/header2.xml": strToU8(header2),
    "word/footer1.xml": strToU8(footer1),
    "word/footnotes.xml": strToU8(footnotes),
    "word/endnotes.xml": strToU8(endnotes),
    "word/comments.xml": strToU8(comments),
    "word/commentsExtended.xml": strToU8(commentsExt),
    "word/people.xml": strToU8(people),
    "docProps/core.xml": strToU8(core),
    "docProps/app.xml": strToU8(app),
    "docProps/custom.xml": strToU8(custom),
    "docProps/thumbnail.jpeg": new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9,
    ]),
    "customXml/item1.xml": strToU8(customXml),
    "customXml/itemProps1.xml": strToU8(customXmlProps),
    "customXml/_rels/item1.xml.rels": strToU8(customXmlRels),
  };
  const bytes = zipSync(files, { level: 6 });

  const pii: TortureFixture["pii"] = [
    { text: "Maria Zielińska", story: "body", label: "PERSON_NAME" },
    { text: "12.05.1985", story: "body", label: "DATE_OF_BIRTH" },
    { text: "Nowak & Wspólnicy", story: "body", label: "ORGANIZATION_NAME" },
    { text: "ul. Lipowa 7, 00-001 Warszawa", story: "body", label: "POSTAL_ADDRESS" },
    { text: "maria.zielinska@example.pl", story: "fields", label: "EMAIL_ADDRESS" },
    { text: "zielinska-maria", story: "fields", label: "URL" },
    { text: "85051212345", story: "body", label: "PERSON_IDENTIFIER" },
    { text: "Anna Kowalska-Nowak", story: "body", label: "PERSON_NAME" },
    { text: "Krzysztof Lewandowski", story: "body", label: "PERSON_NAME" },
    { text: "Tomasz Lewandowski", story: "body", label: "PERSON_NAME" },
    { text: "Piotr Zając", story: "body", label: "PERSON_NAME" },
    { text: "Jan Wiśniewski", story: "body", label: "PERSON_NAME" },
    { text: "600 100 200", story: "body", label: "PHONE_NUMBER" },
    { text: "PL61 1090 1014 0000 0712 1981 2874", story: "body", label: "BANK_ACCOUNT_IDENTIFIER" },
    { text: "Ewa Malinowska", story: "body", label: "PERSON_NAME" },
    { text: "90090912345", story: "body", label: "PERSON_IDENTIFIER" },
    { text: "I C 123/24", story: "header", label: "DOCUMENT_REFERENCE" },
    { text: "22 111 22 33", story: "footer", label: "PHONE_NUMBER" },
    { text: "Marii Zielińskiej", story: "footnotes", label: "PERSON_NAME" },
    { text: "ul. Słoneczna 3, 30-001 Kraków", story: "comments", label: "POSTAL_ADDRESS" },
    { text: "Katarzyna Wójcik", story: "metadata", label: "PERSON_NAME" },
    { text: "Podpis Jana Wiśniewskiego", story: "alt", label: "PERSON_NAME" },
    { text: "Notatka Jana Wiśniewskiego", story: "alt", label: "PERSON_NAME" },
    { text: "KOPIA – Maria Zielińska", story: "alt", label: "PERSON_NAME" },
    { text: "Profil Marii Zielińskiej", story: "links", label: "PERSON_NAME" },
    { text: "Zielińska Maria", story: "metadata", label: "PERSON_NAME" },
    { text: "skan_dowodu_Wisniewski.jpg", story: "alt", label: "PERSON_NAME" },
    // surname alone, only present percent-encoded in a hyperlink target (shown decoded in the links story)
    { text: "Zielińska", story: "links", label: "PERSON_NAME" },
  ];
  return {
    bytes,
    pii,
    // includes values that are only removed by metadata scrubbing (account id, template path, initials...)
    mustVanish: [
      "Zielińsk",
      "Wiśniewsk",
      "Lewandowski",
      "Zając",
      "Wójcik",
      "Malinowska",
      "85051212345",
      "90090912345",
      "kwojcik",
      "katarzyna.wojcik",
      "PL61 1090",
      "600 100 200",
      "22 111 22 33",
      "Słoneczna",
      "Lipowa",
      "Kowalska",
      "I C 123/24",
      "zielinska",
      "Wisniewski",
      "Nowak &amp; Wspólnicy",
      "Nowak & Wspólnicy",
    ],
    keep: [
      "Klient: ",
      "Pełnomocnik: Kancelaria ",
      "napisz do nas",
      "profil",
      "PESEL: ",
      "Druga strona:",
      "zam. Kraków",
      "koniec",
      "Świadek: ",
      "Sprawdzić: ",
      "Strona",
      "Rachunek",
      "Pogrubione przez recenzenta",
      "Sygn. akt ",
      "Zob. pismo ",
    ],
  };
}

/** A minimal document whose WordprocessingML namespace uses a non-"w" prefix (as some XML libraries write it). */
export function buildPrefixedDocx(): Uint8Array {
  const NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const doc = `${DECL}<ns0:document xmlns:ns0="${NS}"><ns0:body><ns0:p><ns0:r><ns0:t xml:space="preserve">Najemca: </ns0:t></ns0:r><ns0:r><ns0:t>Jan Kowal</ns0:t></ns0:r><ns0:r><ns0:t>czyk</ns0:t></ns0:r></ns0:p></ns0:body></ns0:document>`;
  const ct = `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return zipSync({
    "[Content_Types].xml": strToU8(ct),
    "_rels/.rels": strToU8(rels),
    "word/document.xml": strToU8(doc),
  });
}
