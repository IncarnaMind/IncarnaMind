interface IndexedText {
  content_hash: string | null;
  read_hidden_sheets: number;
  text_encoding: string | null;
}

const settings = [
  {
    value: (row: IndexedText) => (row.read_hidden_sheets === 1 ? 1 : 0),
    sql: (alias: string) => `(coalesce(${alias}.read_hidden_sheets, 0) = 1)`,
  },
  {
    value: (row: IndexedText) => row.text_encoding ?? "",
    sql: (alias: string) => `coalesce(${alias}.text_encoding, '')`,
  },
];

export function indexedTextKey(row: IndexedText): string | null {
  return row.content_hash === null
    ? null
    : JSON.stringify([row.content_hash, ...settings.map((setting) => setting.value(row))]);
}

export function indexedTextSql(alias: string, hash: string): string {
  return `json_array(${hash}, ${settings.map((setting) => setting.sql(alias)).join(", ")})`;
}
