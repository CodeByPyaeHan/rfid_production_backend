const {
  build020,
  build082,
  build100,
  build245,
  build250,
  build260,
  build300,
  build490,
  build500,
  build504,
  build520,
  build650,
  build700,
  build856,
} = require("../utils/marcCodeBuild");
const { cleanStr } = require("../utils/marcHelpers");

function buildMarcJson(row) {
  const marc = {};

  const f020 = build020(row.isbn_number);
  if (f020) marc["020"] = f020;

  const authorName = cleanStr(row.author);
  const f100 = build100(row.author, row.authorRole);
  if (f100) marc["100"] = f100;

  const f245 = build245(row.title, row.subtitle, !!authorName);
  if (f245) marc["245"] = f245;

  const f250 = build250(row.edition);
  if (f250) marc["250"] = f250;

  const f260 = build260(row.pubPlace, row.publisher, row.pubYear, {
    normalizeYearFn: true,
  });
  if (f260) marc["260"] = f260;

  const f300 = build300(row.pages, row.illustrations, row.dimensions);
  if (f300) marc["300"] = f300;

  const f490 = build490(row.seriesTitle);
  if (f490) marc["490"] = f490;

  const f500 = build500(row.genNote);
  if (f500) marc["500"] = f500;

  const f520 = build520(row.note);
  if (f520) marc["520"] = f520;

  const f504 = build504(row.bibNote);
  if (f504) marc["504"] = f504;

  const f082 = build082(row.classNumber, { useParseDewey: true });
  if (f082) marc["082"] = f082;

  // const f090 = build090(row.shelfLocation);
  // if (f090) marc["090"] = f090;

  const f650 = build650(row.keywords);
  if (f650) marc["650"] = f650;

  const f700 = build700(row.author2, row.author3);
  if (f700) marc["700"] = f700;

  const f856 = build856(row.ebook_url);
  if (f856) marc["856"] = f856;

  // const f037 = build037(row.acquired_method, row.acquiredDate, row.price);
  // if (f037) marc["037"] = f037;

  return marc;
}

function buildMarcJsonFromForm(form) {
  const marc = {};

  const f020 = build020(form.isbn_number);
  if (f020) marc["020"] = f020;

  const f100 = build100(form.author, form.authorRole);
  if (f100) marc["100"] = f100;

  const f245 = build245(form.title, form.subtitle, !!cleanStr(form.author));
  if (f245) marc["245"] = f245;

  const f250 = build250(form.edition);
  if (f250) marc["250"] = f250;

  const f260 = build260(form.pubPlace, form.publisher, form.pubYear);
  if (f260) marc["260"] = f260;

  const f300 = build300(form.pages, form.illustrations, form.dimensions);
  if (f300) marc["300"] = f300;

  const f490 = build490(form.seriesTitle, form.seriesNo);
  if (f490) marc["490"] = f490;

  const f500 = build500(form.generalNote);
  if (f500) marc["500"] = f500;

  const f504 = build504(form.bibNote);
  if (f504) marc["504"] = f504;

  const f082 = build082(form.classNumber);
  if (f082) marc["082"] = f082;

  const f650 = build650(form.keywords);
  if (f650) marc["650"] = f650;

  const f700 = build700(form.author2, form.author3);
  if (f700) marc["700"] = f700;

  const f856 = build856(form.ebookUrl);
  if (f856) marc["856"] = f856;

  return marc;
}

module.exports = { buildMarcJson, buildMarcJsonFromForm };
