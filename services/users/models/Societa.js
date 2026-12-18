'use strict';
const { Model } = require('sequelize');

module.exports = (sequelize, DataTypes) => {
  class Societa extends Model {
    static associate(models) {
      // Societa has many Soci
      Societa.hasMany(models.Socio, {
        foreignKey: 'societa_id',
        as: 'soci'
      });
      // Societa has many Affiliazioni
      Societa.hasMany(models.SocietaAffiliazioni, {
        foreignKey: 'societa_id',
        as: 'affiliazioni'
      });
    }
  }

  Societa.init({
    denominazione: {
      type: DataTypes.STRING,
      allowNull: false
    },
    licenza_id: {
      type: DataTypes.INTEGER,
      allowNull: true // licenza a cui appartiene la società (una licenza può avere più società)
    },
    codice_fiscale: {
      type: DataTypes.STRING,
      allowNull: false
    },
    partita_iva: {
      type: DataTypes.STRING,
      allowNull: true
    },
    codice_sdi: {
      type: DataTypes.STRING,
      allowNull: true
    },
    pec: {
      type: DataTypes.STRING,
      allowNull: true
    },
    email: {
      type: DataTypes.STRING,
      allowNull: true
    },
    telefono: {
      type: DataTypes.STRING,
      allowNull: true
    },
    indirizzo: {
      type: DataTypes.STRING,
      allowNull: true
    },
    comune: {
      type: DataTypes.STRING,
      allowNull: true
    },
    cap: {
      type: DataTypes.STRING,
      allowNull: true
    },
    logo_path: {
      type: DataTypes.STRING,
      allowNull: true
    },
    footer_text: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    receipt_footer_text: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    email_text: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    cognome_rappr_legale: {
      type: DataTypes.STRING,
      allowNull: true
    },
    nome_rappr_legale: {
      type: DataTypes.STRING,
      allowNull: true
    },
    alias_sms: {
      type: DataTypes.STRING,
      allowNull: true
    },
    alias_email: {
      type: DataTypes.STRING,
      allowNull: true
    },
    smtp_host: {
      type: DataTypes.STRING,
      allowNull: true
    },
    smtp_port: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    smtp_user: {
      type: DataTypes.STRING,
      allowNull: true
    },
    smtp_password: {
      type: DataTypes.STRING,
      allowNull: true
    },
    smtp_secure: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: false
    },
    tipo_anno_associativo: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'solare' // 'solare', 'associativo', 'personalizzato'
    },
    data_inizio_anno_associativo: {
      type: DataTypes.STRING(5), // "DD-MM"
      allowNull: true
    },
    quota_tesseramento_unico: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    },
    // Attiva la sezione "ETS Point" nelle Automazioni. Impostabile solo da un
    // superuser (vedi societaController.updateSocieta): disattivata di default.
    gestore_ets_point: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    },
    // Cadenza del controllo scadenze delle automazioni (vedi utils/automazioniPianificazione.js):
    // null = default, ogni giorno alle 6:00 (Europe/Rome).
    automazioni_pianificazione: {
      type: DataTypes.JSON,
      allowNull: true
    },
    // Ultimo controllo pianificato eseguito dal job (non aggiornato da "Esegui controllo ora").
    automazioni_ultimo_controllo: {
      type: DataTypes.DATE,
      allowNull: true
    },
    // Aspetto della scheda della società nella scelta associazione dell'Area Soci
    // (Configurazione → Aspetto). null = default: nome della società, colori standard.
    area_soci_colore: {
      type: DataTypes.STRING(7), // #rrggbb
      allowNull: true
    },
    area_soci_testo: {
      type: DataTypes.STRING(80),
      allowNull: true
    },
    // Icona Material Symbols (id, es. 'sports_soccer') al posto delle iniziali; null = iniziali
    area_soci_icona: {
      type: DataTypes.STRING(40),
      allowNull: true
    },
    // Mostra il comune sotto il nome nella scheda
    area_soci_mostra_luogo: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true
    },
    tipo_associazione: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'ASD'
    },
    // --- Comunicazioni ordini ---
    // Stati ammessi: 'NON_ATTIVA' | 'CHIEDI' | 'AUTOMATICA'
    com_proforma_stato: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'NON_ATTIVA'
    },
    com_proforma_oggetto: {
      type: DataTypes.STRING,
      allowNull: true
    },
    com_proforma_testo: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    // CCn (copia conoscenza nascosta) alla mail anagrafica della società quando l'invio è AUTOMATICO
    com_proforma_ccn: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    },
    com_pagamento_stato: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'NON_ATTIVA'
    },
    com_pagamento_oggetto: {
      type: DataTypes.STRING,
      allowNull: true
    },
    com_pagamento_testo: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    // CCn (copia conoscenza nascosta) alla mail anagrafica della società quando l'invio è AUTOMATICO
    com_pagamento_ccn: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false
    },
    // Modulo (servizio documents) usato per la compilazione pubblica della
    // Ricevuta Telematica. Nessuna FK reale: Modulo vive in un altro DB/servizio.
    // Se null, si usa il primo modulo della società come default.
    ricevuta_telematica_modulo_id: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    // Prodotto (servizio products) usato per generare automaticamente una
    // proforma quando il socio conferma i propri dati dalla Ricevuta Telematica.
    // Nessuna FK reale: Product vive in un altro DB/servizio. Se null, nessuna
    // proforma viene generata (a differenza del modulo, qui non c'è un default).
    ricevuta_telematica_prodotto_id: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    // Conto (servizio payments) usato come conto di incasso quando le proforme
    // della Ricevuta Telematica vengono confermate in blocco. Nessuna FK reale:
    // Conto vive in un altro DB/servizio.
    ricevuta_telematica_conto_id: {
      type: DataTypes.INTEGER,
      allowNull: true
    },
    // Secret del "certificato" installato come cookie sul browser del cliente per
    // poter accedere alla pagina pubblica Ricevuta Telematica (vedi certificatoController.js).
    // Non va mai esposto nelle risposte pubbliche.
    ricevuta_telematica_certificato_secret: {
      type: DataTypes.STRING,
      allowNull: true
    }
  }, {
    sequelize,
    modelName: 'Societa',
    tableName: 'societa'
  });
  return Societa;
};
