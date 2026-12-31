export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const SIZE_ERROR = 'Import too large. Limit CSV to 2 MiB and the complete request to 5 MiB. Split the file into smaller batches.';
export const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;
