const axios = require("axios");

function extractSubfield(xml, tag, code) {
  const fieldMatch = xml.match(
    new RegExp(
      `<datafield[^>]*tag="${tag}"[^>]*>([\\s\\S]*?)<\\/datafield>`,
      "i",
    ),
  );
  if (!fieldMatch) return "";

  const sfMatch = fieldMatch[1].match(
    new RegExp(
      `<subfield[^>]*code="${code}"[^>]*>([\\s\\S]*?)<\\/subfield>`,
      "i",
    ),
  );
  return sfMatch ? sfMatch[1].replace(/[/:;,.\s]+$/, "").trim() : "";
}

function extractAllSubfields(xml, tag, code) {
  const results = [];
  const fieldRegex = new RegExp(
    `<datafield[^>]*tag="${tag}"[^>]*>([\\s\\S]*?)<\\/datafield>`,
    "gi",
  );
  let fMatch;
  while ((fMatch = fieldRegex.exec(xml)) !== null) {
    const sfRegex = new RegExp(
      `<subfield[^>]*code="${code}"[^>]*>([\\s\\S]*?)<\\/subfield>`,
      "gi",
    );
    let sMatch;
    while ((sMatch = sfRegex.exec(fMatch[1])) !== null) {
      const val = sMatch[1].replace(/[/:;,.\s]+$/, "").trim();
      if (val) results.push(val);
    }
  }
  return results;
}

const lookupLibraryOfCongress = async (isbn) => {
  const url = `https://lx2.loc.gov:210/LCDB?version=1.1&operation=searchRetrieve&query=bath.isbn=${encodeURIComponent(isbn)}&maximumRecords=1&recordSchema=marcxml`;
  const { data: xml } = await axios.get(url, { timeout: 6000 });

  if (!xml || !xml.includes("<datafield")) return null;

  const title = extractSubfield(xml, "245", "a");
  if (!title) return null;

  const extraAuthors = extractAllSubfields(xml, "700", "a");
  const subjects = extractAllSubfields(xml, "650", "a");

  return {
    isbn_number: isbn,
    title,
    subtitle: extractSubfield(xml, "245", "b") || undefined,
    author: extractSubfield(xml, "100", "a") || undefined,
    author2: extraAuthors[0] || undefined,
    author3: extraAuthors[1] || undefined,
    edition: extractSubfield(xml, "250", "a") || undefined,
    pubPlace:
      extractSubfield(xml, "264", "a") ||
      extractSubfield(xml, "260", "a") ||
      undefined,
    publisher:
      extractSubfield(xml, "264", "b") ||
      extractSubfield(xml, "260", "b") ||
      undefined,
    pubYear:
      (
        extractSubfield(xml, "264", "c") || extractSubfield(xml, "260", "c")
      ).match(/\d{4}/)?.[0] || undefined,
    pages: extractSubfield(xml, "300", "a") || undefined,
    illustrations: extractSubfield(xml, "300", "b") || undefined,
    dimensions: extractSubfield(xml, "300", "c") || undefined,
    seriesTitle: extractSubfield(xml, "490", "a") || undefined,
    classNumber:
      extractSubfield(xml, "082", "a") ||
      extractSubfield(xml, "050", "a") ||
      undefined,
    generalNote: extractSubfield(xml, "500", "a") || undefined,
    bibNote: extractSubfield(xml, "504", "a") || undefined,
    keywords: subjects,
  };
};

module.exports = { lookupLibraryOfCongress };
