-- Katalog layanan Dreamy Laundry sesuai hasil wawancara (dokumen Sprint, bagian
-- "D. Informasi Layanan dan Harga"). Tarif kiloan dibedakan per durasi selesainya.
-- Idempotent dan ikut memperbarui harga bila tarif lama berubah.
INSERT INTO services (name, description, category, unit, price, est_hours, active) VALUES
 ('Cuci Gosok (3 Hari)',           'Cuci bersih + setrika rapi, selesai 3 hari',      'kiloan',  'kg',  5000, 72, true),
 ('Cuci Gosok (1 Hari)',           'Cuci bersih + setrika rapi, selesai 1 hari',      'express', 'kg', 10000, 24, true),
 ('Cuci Gosok (6 Jam)',            'Prioritas cuci + setrika, selesai 6 jam',         'express', 'kg', 12000,  6, true),
 ('Cuci Kering (3 Hari)',          'Cuci bersih + kering lipat, selesai 3 hari',      'kiloan',  'kg',  4000, 72, true),
 ('Cuci Kering (1 Hari)',          'Cuci bersih + kering lipat, selesai 1 hari',      'express', 'kg',  8000, 24, true),
 ('Cuci Kering (6 Jam)',           'Prioritas cuci + kering lipat, selesai 6 jam',    'express', 'kg', 10000,  6, true),
 ('Cuci Basah (3 Hari)',           'Cuci bersih tanpa pengeringan, selesai 3 hari',   'kiloan',  'kg',  3000, 72, true),
 ('Sprei',                         'Cuci satuan sprei bersih & wangi',                'satuan',  'pcs',10000, 72, true),
 ('Bedcover',                      'Cuci satuan bedcover bersih & rapi',              'satuan',  'pcs',20000, 72, true),
 ('Boneka, Bantal, dan Guling',    'Cuci khusus boneka, bantal, atau guling',         'satuan',  'pcs',15000, 72, true),
 ('Karpet',                        'Cuci bersih karpet satuan',                       'satuan',  'pcs',15000, 72, true),
 ('Sepatu',                        'Cuci bersih sepatu satuan',                       'satuan',  'pcs',25000, 72, true),
 ('Custom (Baju Satuan, Jas, dan Lainnya)','Tarif dihitung secara manual oleh kasir', 'satuan',  'pcs',    0, 72, true)
ON CONFLICT (name) DO UPDATE SET
  description = EXCLUDED.description,
  category    = EXCLUDED.category,
  unit        = EXCLUDED.unit,
  price       = EXCLUDED.price,
  est_hours   = EXCLUDED.est_hours,
  active      = EXCLUDED.active;

INSERT INTO aromas (name) VALUES ('Ocean Fresh'),('Lavender Dream'),('Soft Floral'),('Sakura Blossom')
ON CONFLICT (name) DO NOTHING;
