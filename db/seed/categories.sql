INSERT INTO categories (code, name_fr, name_ar)
VALUES
  ('roads', 'Voirie et routes', 'الطرق والأرصفة'),
  ('lighting', 'Éclairage public', 'الإنارة العمومية'),
  ('waste', 'Propreté et déchets', 'النظافة والنفايات'),
  ('water', 'Eau et assainissement', 'الماء والتطهير'),
  ('green', 'Espaces verts', 'المساحات الخضراء')
ON CONFLICT (code) DO UPDATE SET
  name_fr = EXCLUDED.name_fr,
  name_ar = EXCLUDED.name_ar;
