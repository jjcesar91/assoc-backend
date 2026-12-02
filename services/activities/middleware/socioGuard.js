// Ruolo "socio" (Area Soci): da montare dopo authenticateToken.
// Il socio legge i corsi delle proprie società e le proprie iscrizioni.
// Tutto il resto (anagrafiche, iscrizioni altrui, presenze, scritture) è
// riservato agli operatori.

const societaConsentite = (user) =>
    [user.societaId, ...(Array.isArray(user.societaIds) ? user.societaIds : [])]
        .map(Number).filter(Number.isInteger);

module.exports = function socioGuard(req, res, next) {
    if (req.user?.role !== 'socio') return next();
    const societaOk = societaConsentite(req.user).includes(Number(req.query.societaId));
    if (req.method === 'GET' && societaOk) {
        if (/^\/corsi\/?$/.test(req.path)) return next();
        const m = req.path.match(/^\/corsi\/socio\/(\d+)\/?$/);
        if (m && Number(m[1]) === Number(req.user.socio_ref_id)) return next();
    }
    return res.status(403).json({ error: 'Operazione non consentita' });
};
