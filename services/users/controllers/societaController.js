const { Op } = require('sequelize');
const models = require('../models');
const { Societa, SocietaAffiliazioni, Licenza } = models;
const { ensureLicenzaForSocieta } = require('../utils/licenze');
const { createSocietaDefaults } = require('../utils/societaDefaults');
const { cookieName, certificatoValido } = require('../utils/rtCertificato');

const getUserScope = (req) => {
    const role = req.user?.role || 'user';
    const societaId = req.user?.societaId != null ? parseInt(req.user.societaId, 10) : null;
    // Elenco delle società consentite (utente multi-società: stessa email in più società).
    const societaIds = Array.isArray(req.user?.societaIds)
        ? req.user.societaIds.map((id) => parseInt(id, 10)).filter(Number.isInteger)
        : [];
    return { role, societaId, societaIds };
};

class SocietaController {

    // Get all Societa
    async getAllSocieta(req, res) {
        try {
            const { role, societaId, societaIds } = getUserScope(req);
            let where;
            if (role === 'superuser') {
                where = undefined;                                  // tutte
            } else if (societaIds.length > 1) {
                where = { id: { [Op.in]: societaIds } };            // multi-società: la tendina
            } else if (Number.isInteger(societaId)) {
                where = { id: societaId };
            } else {
                where = { id: -1 };
            }

            const societa = await Societa.findAll({
                where,
                include: [{
                    model: SocietaAffiliazioni,
                    as: 'affiliazioni'
                }]
            });
            return res.status(200).json(societa);
        } catch (error) {
            console.error('Error fetching societa:', error);
            return res.status(500).json({ error: error.message });
        }
    }

    // Get Societa by ID
    async getSocietaById(req, res) {
        try {
            const { id } = req.params;
            const requestedId = parseInt(id, 10);
            const { role, societaId, societaIds } = getUserScope(req);

            // Consentito se è la società attiva oppure una delle società consentite (multi-società).
            const allowed = requestedId === societaId || societaIds.includes(requestedId);
            if (role !== 'superuser' && Number.isInteger(societaId) && !allowed) {
                return res.status(403).json({ message: 'Forbidden' });
            }

            const societa = await Societa.findByPk(id, {
                include: [{
                    model: SocietaAffiliazioni,
                    as: 'affiliazioni'
                }]
            });
            
            if (!societa) {
                return res.status(404).json({ message: 'Societa not found' });
            }
            
            return res.status(200).json(societa);
        } catch (error) {
            console.error('Error fetching societa:', error);
            return res.status(500).json({ error: error.message });
        }
    }

    // Create Societa
    // Senza licenza_id la società apre una nuova licenza (ne è la società di
    // registrazione); con licenza_id (solo superuser, Backoffice → Licenza →
    // Società) viene aggiunta a una licenza esistente.
    async createSocieta(req, res) {
        try {
            const { licenza_id: licenzaIdRaw, ...societaData } = req.body || {};
            let licenzaId = null;
            if (licenzaIdRaw !== undefined && licenzaIdRaw !== null && licenzaIdRaw !== '') {
                if (req.user?.role !== 'superuser') {
                    return res.status(403).json({ error: 'Solo un superuser può aggiungere società a una licenza' });
                }
                const licenza = await Licenza.findByPk(parseInt(licenzaIdRaw, 10));
                if (!licenza) return res.status(400).json({ error: 'Licenza non trovata' });
                licenzaId = licenza.id;
            }

            const societa = await Societa.create({ ...societaData, licenza_id: licenzaId });
            await createSocietaDefaults(societa, req.headers.authorization);

            // Nessuna licenza indicata: la società apre una nuova licenza, Free e in
            // attesa di attivazione dal Backoffice.
            if (!licenzaId) {
                try {
                    await ensureLicenzaForSocieta(models, societa, { nuova: true });
                } catch (licenzaError) {
                    console.error('Error creating default licenza:', licenzaError);
                }
            }

            return res.status(201).json(societa);
        } catch (error) {
            console.error('Error creating societa:', error);
            return res.status(500).json({ error: error.message });
        }
    }

    // Update Societa
    async updateSocieta(req, res) {
        let transaction;
        try {
            transaction = await Societa.sequelize.transaction();
            const { id } = req.params;
            const societa = await Societa.findByPk(id, { transaction });

            if (!societa) {
                await transaction.rollback();
                return res.status(404).json({ message: 'Societa not found' });
            }

            // Explicitly allow the new fields update
            const {
                denominazione, codice_fiscale, partita_iva, codice_sdi, pec, email, telefono,
                indirizzo, comune, cap, cognome_rappr_legale, nome_rappr_legale,
                alias_sms, alias_email, affiliazioni,
                tipo_anno_associativo, data_inizio_anno_associativo,
                footer_text, email_text, receipt_footer_text, // Added template fields
                quota_tesseramento_unico,  // Impostazione quota+tesseramento unico
                tipo_associazione,  // ASD o APS
                gestore_ets_point,  // Attiva sezione ETS Point in Automazioni (solo superuser)
                // Comunicazioni ordini
                com_proforma_stato, com_proforma_oggetto, com_proforma_testo, com_proforma_ccn,
                com_pagamento_stato, com_pagamento_oggetto, com_pagamento_testo, com_pagamento_ccn,
                ricevuta_telematica_modulo_id,   // Modulo attivo per la Ricevuta Telematica
                ricevuta_telematica_prodotto_id, // Prodotto usato per generare la proforma automatica
                ricevuta_telematica_conto_id,    // Conto usato per confermare in blocco le proforme
                area_soci_colore, area_soci_testo, // Aspetto della scheda nella scelta associazione (Area Soci)
                area_soci_icona, area_soci_mostra_luogo
            } = req.body;

            const updatePayload = {
                denominazione, codice_fiscale, partita_iva, codice_sdi, pec, email, telefono,
                indirizzo, comune, cap, cognome_rappr_legale, nome_rappr_legale,
                alias_sms, alias_email,
                tipo_anno_associativo, data_inizio_anno_associativo,
                footer_text, email_text, receipt_footer_text, // Added template fields
                quota_tesseramento_unico,  // Impostazione quota+tesseramento unico
                tipo_associazione,  // ASD o APS
                // Comunicazioni ordini
                com_proforma_stato, com_proforma_oggetto, com_proforma_testo, com_proforma_ccn,
                com_pagamento_stato, com_pagamento_oggetto, com_pagamento_testo, com_pagamento_ccn
            };

            if (ricevuta_telematica_modulo_id !== undefined) {
                updatePayload.ricevuta_telematica_modulo_id = ricevuta_telematica_modulo_id;
            }
            if (ricevuta_telematica_prodotto_id !== undefined) {
                updatePayload.ricevuta_telematica_prodotto_id = ricevuta_telematica_prodotto_id;
            }
            if (ricevuta_telematica_conto_id !== undefined) {
                updatePayload.ricevuta_telematica_conto_id = ricevuta_telematica_conto_id;
            }

            // Aspetto Area Soci: stringa vuota = torna al default (null)
            if (area_soci_colore !== undefined) {
                const colore = area_soci_colore ? String(area_soci_colore).trim().toLowerCase() : null;
                if (colore && !/^#[0-9a-f]{6}$/.test(colore)) {
                    await transaction.rollback();
                    return res.status(400).json({ error: 'Colore non valido: usa il formato #rrggbb.' });
                }
                updatePayload.area_soci_colore = colore;
            }
            if (area_soci_testo !== undefined) {
                const testo = area_soci_testo ? String(area_soci_testo).trim() : '';
                if (testo.length > 80) {
                    await transaction.rollback();
                    return res.status(400).json({ error: 'Il testo può avere al massimo 80 caratteri.' });
                }
                updatePayload.area_soci_testo = testo || null;
            }
            if (area_soci_icona !== undefined) {
                const icona = area_soci_icona ? String(area_soci_icona).trim() : null;
                if (icona && !/^[a-z0-9_]{1,40}$/.test(icona)) {
                    await transaction.rollback();
                    return res.status(400).json({ error: 'Icona non valida.' });
                }
                updatePayload.area_soci_icona = icona;
            }
            if (area_soci_mostra_luogo !== undefined) {
                updatePayload.area_soci_mostra_luogo = area_soci_mostra_luogo !== false && area_soci_mostra_luogo !== 'false';
            }

            // gestore_ets_point è visibile e modificabile solo da un superuser:
            // un utente non superuser non può alterarlo nemmeno chiamando l'API direttamente.
            if (req.user?.role === 'superuser' && gestore_ets_point !== undefined) {
                updatePayload.gestore_ets_point = gestore_ets_point;
            }

            await societa.update(updatePayload, { transaction });

            if (affiliazioni && Array.isArray(affiliazioni)) {
                // Delete existing
                await SocietaAffiliazioni.destroy({
                    where: { societa_id: id },
                    transaction
                });

                // Add new
                if (affiliazioni.length > 0) {
                    const newAffiliazioni = affiliazioni.map(a => ({
                        societa_id: id,
                        tipo: a.tipo,
                        nome: a.nome
                    }));
                    await SocietaAffiliazioni.bulkCreate(newAffiliazioni, { transaction });
                }
            }
            
            await transaction.commit();

            // Refresh to return full object with affiliations
            const updatedSocieta = await Societa.findByPk(id, {
                include: [{ model: SocietaAffiliazioni, as: 'affiliazioni' }]
            });

            return res.status(200).json(updatedSocieta);
        } catch (error) {
            if (transaction) await transaction.rollback();
            console.error('Error updating societa:', error);
            return res.status(500).json({ error: error.message });
        }
    }

    // Get Societa by ID — versione PUBBLICA (nessuna autenticazione), usata dalla
    // pagina pubblica /ricevuta-telematica/:societaId. Espone solo i campi
    // necessari per l'intestazione e il form: mai credenziali SMTP o dati sensibili.
    // Bloccata (403) se il browser non ha installato il certificato di questa
    // società (vedi utils/rtCertificato.js): impedisce l'apertura della pagina a
    // chi conosce solo il link.
    async getSocietaPubblica(req, res) {
        try {
            const { id } = req.params;
            const societa = await Societa.findByPk(id, {
                attributes: [
                    'id', 'denominazione', 'indirizzo', 'comune', 'cap',
                    'codice_fiscale', 'partita_iva', 'logo_path', 'footer_text', 'receipt_footer_text',
                    'ricevuta_telematica_modulo_id', 'ricevuta_telematica_prodotto_id',
                    'ricevuta_telematica_certificato_secret',
                    // per calcolare l'anno contabile (controllo duplicati proforma telematica)
                    'tipo_anno_associativo', 'data_inizio_anno_associativo'
                ]
            });

            if (!societa) {
                return res.status(404).json({ message: 'Societa not found' });
            }

            const cookieToken = req.cookies?.[cookieName(id)];
            if (!certificatoValido(societa, cookieToken)) {
                return res.status(403).json({ message: 'Certificato non valido o non installato su questo browser' });
            }

            const { ricevuta_telematica_certificato_secret, ...pubblica } = societa.get({ plain: true });
            return res.status(200).json(pubblica);
        } catch (error) {
            console.error('Error fetching societa (pubblica):', error);
            return res.status(500).json({ error: error.message });
        }
    }

    // Upload Logo
    async uploadLogo(req, res) {
        try {
            const { id } = req.params;
            const societa = await Societa.findByPk(id);

            if (!societa) {
                return res.status(404).json({ message: 'Societa not found' });
            }

            if (!req.file) {
                 return res.status(400).json({ message: 'No file uploaded' });
            }

            const logoPath = `uploads/${req.file.filename}`;
            
            societa.logo_path = logoPath;
            await societa.save();

            return res.status(200).json({ message: 'Logo uploaded successfully', logo_path: logoPath });
        } catch (error) {
             console.error('Error uploading logo:', error);
             return res.status(500).json({ error: error.message });
        }
    }
}

module.exports = new SocietaController();
