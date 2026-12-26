export const field = value => String(value ?? "").replace(/[\x00-\x1f\x7f-\x9f]/g, " ");

export function tsv(rows) {
  for (const row of rows) {
    console.log([row.name || row.title, row.url, row.poster].map(field).join("\t"));
  }
}
