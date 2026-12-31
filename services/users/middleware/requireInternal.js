const crypto = require('crypto');

// Protegge gli endpoint interni (chiamate service-to-service sulla rete docker).
// Richiede l'header x-internal-secret uguale a INTERNAL_API_SECRET; se il segreto
// non è configurato rifiuta tutto. Il gateway nginx blocca comunque /api/internal
// per le richieste che arrivano da fuori.
const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();

module.exports = function requireInternal(req, res, next) {
    const expected = process.env.INTERNAL_API_SECRET;
    const provided = req.headers['x-internal-secret'];
    if (!expected || !provided || !crypto.timingSafeEqual(digest(provided), digest(expected))) {
        return res.status(403).json({ error: 'Accesso interno non autorizzato' });
    }
    next();
};
