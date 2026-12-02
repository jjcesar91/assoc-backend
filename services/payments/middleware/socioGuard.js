// Ruolo "socio" (Area Soci): da montare dopo authenticateToken.
// Il socio usa le rotte /socio/* (che ricavano socio e società dal token) e
// l'elenco dei propri pagamenti (abbonamenti), solo con il proprio socio_id e una
// delle proprie società. Tutto il resto è riservato agli operatori.

const societaConsentite = (user) =>
    [user.societaId, ...(Array.isArray(user.societaIds) ? user.societaIds : [])]
        .map(Number).filter(Number.isInteger);

module.exports = function socioGuard(req, res, next) {
    if (req.user?.role !== 'socio') return next();
    if (req.path.startsWith('/socio/')) return next();
    if (req.method === 'GET' && (req.path === '/' || req.path === '')
        && Number(req.query.socio_id) === Number(req.user.socio_ref_id)
        && societaConsentite(req.user).includes(Number(req.query.societa_id))) {
        return next();
    }
    return res.status(403).json({ error: 'Operazione non consentita' });
};
