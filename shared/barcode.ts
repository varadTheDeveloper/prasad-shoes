// India Post barcode on a parcel: 2 letters + 9 digits + IN (all of the client's start with EY).
// The last digit is NOT checked: most of his real numbers do not follow the international check-digit rule.

/** What was typed or scanned -> "EY585201264IN". Spaces, small letters and only the 9 digits are fine
 *  ("585201264" -> "EY585201264IN"). null when it cannot be a barcode. */
export function cleanBarcode(s: string): string | null {
  const t = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^\d{9}$/.test(t)) return `EY${t}IN`;
  return /^[A-Z]{2}\d{9}IN$/.test(t) ? t : null;
}

/** Weight box: whole grams, 20 g to 35 kg (Speed Post's limit). null when it is not that. */
export function cleanGrams(s: string): number | null {
  const n = Number(s.trim());
  return /^\d{1,5}$/.test(s.trim()) && n >= 20 && n <= 35_000 ? n : null;
}

/** One parcel on the Post Office screen (GET /api/post/list). */
export interface PostItem {
  id: number;
  ship_name: string;
  city: string;
  pincode: string;
  payment_type: 'COD' | 'PREPAID';
  amount: number | null;
  barcode: string | null;
  grams: number | null;
}
export interface PostList {
  from: string; // the days shown, 'YYYY-MM-DD'
  to: string;
  items: PostItem[]; // printed orders only
  /** Orders of these days (and later ones, when no day was picked) whose label is not printed yet: not in the sheet. */
  notPrinted: { COD: number; PREPAID: number };
  ownerEmail: string; // '' = email not set up on the server
  postEmail: string; // '' = POST_OFFICE_EMAIL not set on the server
  /** Last time some of these parcels were emailed to the post office (ISO time) and how many. */
  sentAt: string | null;
  sentCount: number;
}
