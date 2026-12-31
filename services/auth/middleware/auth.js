const jwt = require('jsonwebtoken');

// Nessun valore di ripiego: senza segreto il servizio non deve partire.
if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET non configurato');
if (!process.env.JWT_REFRESH_SECRET) throw new Error('JWT_REFRESH_SECRET non configurato');

const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) return res.sendStatus(401);

  jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
    if (err) return res.sendStatus(err.name === 'TokenExpiredError' ? 401 : 403);
    req.user = user;
    next();
  });
};

const requireAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin' && req.user?.role !== 'superuser') {
    return res.status(403).json({ error: 'Accesso riservato agli amministratori' });
  }
  next();
};

const requireSuperuser = (req, res, next) => {
  if (req.user?.role !== 'superuser') {
    return res.status(403).json({ error: 'Accesso riservato ai superuser' });
  }
  next();
};

module.exports = authenticateToken;
module.exports.requireAdmin = requireAdmin;
module.exports.requireSuperuser = requireSuperuser;
