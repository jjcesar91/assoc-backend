const jwt = require('jsonwebtoken');

// Nessun valore di ripiego: senza segreto il servizio non deve partire.
if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET non configurato');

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

module.exports = authenticateToken;
