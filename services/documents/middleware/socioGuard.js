// Ruolo "socio" (Area Soci): da montare dopo authenticateToken.
// Il frontend del socio non usa questo servizio: le rotte sono riservate agli operatori.
module.exports = function socioGuard(req, res, next) {
    if (req.user?.role === 'socio') return res.status(403).json({ error: 'Operazione non consentita' });
    return next();
};
