// Ruolo "socio" (Area Soci): da montare dopo authenticateToken.
// Il socio legge solo i prodotti delle proprie società (nomi nelle ricevute,
// scadenze degli abbonamenti). Le scritture sono riservate agli operatori.

const societaConsentite = (user) =>
    [user.societaId, ...(Array.isArray(user.societaIds) ? user.societaIds : [])]
        .map(Number).filter(Number.isInteger);

module.exports = function socioGuard(req, res, next) {
    if (req.user?.role !== 'socio') return next();
    if (req.method === 'GET' && (req.path === '/' || req.path === '')
        && societaConsentite(req.user).includes(Number(req.query.societaId))) {
        return next();
    }
    return res.status(403).json({ error: 'Operazione non consentita' });
};
