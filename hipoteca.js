// Módulo independiente de la hipoteca: tabla y rutas propias.
const path = require('path');
const DUENO = process.env.HIPOTECA_USER || 'DANI';
const H = [['h01','2026-03-13',5000],['h02','2026-03-14',2000],['h03','2026-03-30',1000],['h04','2026-05-10',300],['h05','2026-05-19',300],['h06','2026-05-29',500],['h07','2026-07-01',500],['h08','2026-07-23',200],['h09','2026-07-30',400],['h10','2026-10-29',200],['h11','2026-12-02',100],['h12','2026-12-21',200],['h13','2026-12-26',1000],['h14','2026-12-30',500]];

module.exports = (app, { pool, auth, wrap }) => {
  let lista;
  const preparar = () => (lista = lista || pool.query(`CREATE TABLE IF NOT EXISTS hipoteca_docs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    col TEXT NOT NULL, id TEXT NOT NULL, data JSONB NOT NULL,
    PRIMARY KEY (user_id, col, id))`).catch((e) => { lista = null; throw e; }));

  const soloDueno = (req, res, next) =>
    req.user.username === DUENO ? next() : res.status(403).json({ error: 'Página privada.' });

  app.get('/hipoteca.html', (req, res) => {
    res.set('Cache-Control', 'no-store');
    auth(req, res, () => soloDueno(req, res, () =>
      res.sendFile(path.join(__dirname, 'privado', 'hipoteca.html'))));
  });

  const ruta = '/api/hipoteca/:col';
  const valida = (req, res, next) =>
    ['amort', 'ajustes'].includes(req.params.col) ? next() : res.sendStatus(404);

  app.get(ruta, auth, soloDueno, valida, wrap(async (req, res) => {
    await preparar();
    const leer = () => pool.query('SELECT id, data FROM hipoteca_docs WHERE user_id = $1 AND col = $2 ORDER BY id',
      [req.user.id, req.params.col]);
    let { rows } = await leer();
    if (!rows.length && req.params.col === 'amort') {
      for (const [id, f, x] of H) {
        await pool.query('INSERT INTO hipoteca_docs VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
          [req.user.id, 'amort', id, { f, x, m: 'plazo' }]);
      }
      ({ rows } = await leer());
    }
    res.json(rows);
  }));

  app.put(ruta + '/:id', auth, soloDueno, valida, wrap(async (req, res) => {
    await preparar();
    await pool.query(`INSERT INTO hipoteca_docs VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id, col, id) DO UPDATE SET data = $4`,
      [req.user.id, req.params.col, req.params.id, req.body]);
    res.json({ ok: true });
  }));

  app.delete(ruta + '/:id', auth, soloDueno, valida, wrap(async (req, res) => {
    await preparar();
    await pool.query('DELETE FROM hipoteca_docs WHERE user_id = $1 AND col = $2 AND id = $3',
      [req.user.id, req.params.col, req.params.id]);
    res.json({ ok: true });
  }));
};
