-- "Post Office Excel" (client, 29 Dec 2026): the India Post barcode stuck on the parcel, e.g. EY123456789IN.
-- Typed or scanned on the Post Office screen. One barcode = one parcel. (A deleted order gives its barcode free.)
ALTER TABLE orders ADD COLUMN barcode VARCHAR(13);
CREATE UNIQUE INDEX orders_barcode_uq ON orders (barcode) WHERE barcode IS NOT NULL;
