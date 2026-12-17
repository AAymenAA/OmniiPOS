(function () {
  'use strict';

  const STRINGS = {
    ar: {
      navIssue: 'إصدار ترخيص',
      navVerify: 'التحقق من مفتاح',
      navVault: 'خزنة المفتاح والسجل',
      vaultStatusLabel: 'حالة خزنة التوقيع',
      manageVaultBtn: 'إدارة المفتاح الخاص',
      issuePageTitle: 'إصدار مفتاح تفعيل دائم',
      verifyPageTitle: 'التحقق من صحة مفتاح تفعيل',
      vaultPageTitle: 'خزنة المفتاح الخاص وسجل التراخيص',
      vaultReady: 'جاهز ومشفّر',
      vaultMissing: 'غير مضبوط',
      vaultMismatch: 'لا يطابق العملاء',
      vaultMissingBanner:
        'لم يتم استيراد المفتاح الخاص بعد. استورد ملف المفتاح الخاص (omnipos-vendor-private.pem) لتتمكن من توقيع التراخيص.',
      importKeyNowBtn: 'فتح خزنة المفتاح',
      clientDetailsHeading: 'بيانات العميل وجهاز السيرفر',
      clientDetailsSub:
        'الصق رمز هوية الجهاز المنسوخ من شاشة OmniPOS ليتم ربط الترخيص بالبصمة وشريحة TPM/CNG.',
      customerLabel: 'اسم العميل / المتجر',
      customerPlaceholder: 'مثال: سوبر ماركت النور',
      identityLabel: 'رمز هوية السيرفر (OMNI-ID-... أو OMNI-SRV-...)',
      maxDevicesLabel: 'عدد الأجهزة المسموح بها',
      notesLabel: 'ملاحظات (اختياري)',
      notesPlaceholder: '1 Server + 3 POS LAN',
      generateBtn: 'توليد مفتاح التفعيل (OMNI1)',
      issuedOutputHeading: 'الترخيص الصادر',
      issuedOutputSub: 'المفتاح موقع رقمياً بخوارزمية Ed25519 ويعمل لدى العميل بدون إنترنت.',
      issuedEmptyText:
        'أدخل بيانات العميل ورمز الهوية واضغط «توليد مفتاح التفعيل» لإصدار المفتاح وتصديره.',
      outLicenseId: 'معرّف الترخيص',
      outCustomer: 'العميل / المتجر',
      outFingerprint: 'بصمة السيرفر',
      outDeviceKey: 'معرّف مفتاح TPM/CNG',
      outMaxDevices: 'الأجهزة المسموح بها',
      outIssuedAt: 'تاريخ الإصدار',
      outActivationKey: 'مفتاح التفعيل النهائي (OMNI1)',
      copyKeyBtn: 'نسخ مفتاح التفعيل',
      exportFileBtn: 'تصدير كملف للعميل (.txt)',
      verifyHeading: 'التحقق من مفتاح تفعيل',
      verifySub: 'تحقق من صحة التوقيع الرقمي ومحتويات أي مفتاح تفعيل ومطابقته لهوية جهاز محدد.',
      verifyKeyLabel: 'مفتاح التفعيل (OMNI1-...)',
      verifyIdentityLabel: 'رمز هوية الجهاز للمطابقة (اختياري)',
      verifySubmitBtn: 'فحص التوقيع والبيانات',
      vaultTitle: 'خزنة المفتاح الخاص (محلي ومشفّر)',
      vaultSub:
        'المفتاح الخاص يُحفظ مشفراً محلياً عبر حماية نظام التشغيل (Windows DPAPI) ولا يُرفع إلى GitHub أو تطبيق العملاء.',
      vaultConfiguredDt: 'حالة المفتاح الخاص',
      vaultProtectionDt: 'آلية التشفير المحلية',
      vaultKeyFpDt: 'بصمة المفتاح المحفوظ',
      vaultClientMatchDt: 'التطابق مع نسخة العملاء',
      importFileBtn: 'استيراد ملف المفتاح (.pem)',
      pastePemBtn: 'لصق نص PEM',
      generateKeypairBtn: 'إنشاء زوج مفاتيح جديد',
      clearVaultBtn: 'حذف المفتاح من الخزنة',
      pastePemLabel: 'الصق محتوى omnipos-vendor-private.pem',
      savePemBtn: 'حفظ وتشفير في الخزنة',
      generatedPairNote:
        'احفظ المفتاح الخاص على جهازك فقط. وإذا أردت اعتماده في نسخ العملاء الجديدة، ضع كود المفتاح العام في server/licensePublicKey.ts.',
      generatedPublicLabel: 'كود المفتاح العام (server/licensePublicKey.ts)',
      saveGenPrivBtn: 'حفظ ملف المفتاح الخاص (.pem) واستيراده للخزنة',
      copyGenPubBtn: 'نسخ كود المفتاح العام',
      ledgerTitle: 'سجل التراخيص الصادرة محلياً',
      ledgerSub: 'سجل للرجوع السريع وإعادة التصدير على جهازك فقط.',
      ledgerSearchPlaceholder: 'بحث بالعميل أو معرّف الترخيص...',
      colLicenseId: 'المعرّف',
      colCustomer: 'العميل',
      colServerId: 'هوية السيرفر',
      colDevices: 'الأجهزة',
      colDate: 'التاريخ',
      colActions: 'الإجراءات',
      ledgerEmpty: 'لا توجد تراخيص مصدرة مسجلة على هذا الجهاز بعد.',
      identityValidV2: 'صالح (v2 مرتبط بشريحة TPM/CNG)',
      identityValidV1: 'صالح (v1 بالبصمة فقط)',
      keyCopiedMsg: 'تم نسخ مفتاح التفعيل إلى الحافظة.',
      exportedMsg: 'تم تصدير ملف الترخيص بنجاح.',
      vaultImportedMsg: 'تم استيراد المفتاح الخاص وتشفيره بنجاح.',
      vaultClearedMsg: 'تمت إزالة المفتاح الخاص من الخزنة المحلية.',
      yesMatch: 'متطابق مع العملاء',
      noMatch: 'غير متطابق',
      configuredYes: 'مخزّن ومفعّل',
      configuredNo: 'غير مضبوط',
      copyAction: 'نسخ',
      exportAction: 'تصدير',
      deleteAction: 'حذف',
    },
    fr: {
      navIssue: 'Émettre une licence',
      navVerify: 'Vérifier une clé',
      navVault: 'Coffre-fort & Historique',
      vaultStatusLabel: 'État du coffre-fort',
      manageVaultBtn: 'Gérer la clé privée',
      issuePageTitle: 'Émettre une clé d’activation permanente',
      verifyPageTitle: 'Vérifier une clé d’activation',
      vaultPageTitle: 'Coffre-fort de clé privée & Historique',
      vaultReady: 'Prêt et chiffré',
      vaultMissing: 'Non configuré',
      vaultMismatch: 'Clé non concordante',
      vaultMissingBanner:
        'Aucune clé privée importée. Importez omnipos-vendor-private.pem pour pouvoir signer des licences.',
      importKeyNowBtn: 'Ouvrir le coffre-fort',
      clientDetailsHeading: 'Détails client et identité du serveur',
      clientDetailsSub:
        'Collez le code d’identité (OMNI-ID-...) copié depuis OmniPOS pour lier la licence à la machine et à sa clé TPM/CNG.',
      customerLabel: 'Nom du client / magasin',
      customerPlaceholder: 'Ex : Supermarché El Nour',
      identityLabel: 'Code d’identité serveur (OMNI-ID-... ou OMNI-SRV-...)',
      maxDevicesLabel: 'Nombre maximal d’appareils autorisés',
      notesLabel: 'Notes (optionnel)',
      notesPlaceholder: '1 Server + 3 POS LAN',
      generateBtn: 'Générer la clé d’activation (OMNI1)',
      issuedOutputHeading: 'Licence générée',
      issuedOutputSub: 'Signée hors ligne par Ed25519 et prête pour le poste serveur client.',
      issuedEmptyText:
        'Renseignez le client et le code d’identité puis cliquez sur « Générer la clé d’activation ».',
      outLicenseId: 'ID de licence',
      outCustomer: 'Client / Magasin',
      outFingerprint: 'Empreinte serveur',
      outDeviceKey: 'Clé TPM/CNG',
      outMaxDevices: 'Appareils max',
      outIssuedAt: 'Date d’émission',
      outActivationKey: 'Clé d’activation (OMNI1)',
      copyKeyBtn: 'Copier la clé',
      exportFileBtn: 'Exporter pour le client (.txt)',
      verifyHeading: 'Vérifier une clé d’activation',
      verifySub: 'Contrôlez la signature Ed25519, le contenu et la correspondance machine.',
      verifyKeyLabel: 'Clé d’activation (OMNI1-...)',
      verifyIdentityLabel: 'Code d’identité cible (optionnel)',
      verifySubmitBtn: 'Vérifier la signature',
      vaultTitle: 'Coffre-fort local chiffré (Windows DPAPI)',
      vaultSub:
        'La clé privée reste chiffrée localement sur votre poste et n’est jamais envoyée vers GitHub ni aux clients.',
      vaultConfiguredDt: 'État de la clé privée',
      vaultProtectionDt: 'Protection système',
      vaultKeyFpDt: 'Empreinte de clé',
      vaultClientMatchDt: 'Correspondance clients',
      importFileBtn: 'Importer un fichier (.pem)',
      pastePemBtn: 'Coller un PEM',
      generateKeypairBtn: 'Générer une paire de clés',
      clearVaultBtn: 'Effacer la clé du coffre',
      pastePemLabel: 'Collez le contenu de omnipos-vendor-private.pem',
      savePemBtn: 'Chiffrer et enregistrer',
      generatedPairNote:
        'Conservez la clé privée uniquement sur votre PC. La clé publique va dans server/licensePublicKey.ts.',
      generatedPublicLabel: 'Code clé publique (server/licensePublicKey.ts)',
      saveGenPrivBtn: 'Enregistrer (.pem) et importer',
      copyGenPubBtn: 'Copier la clé publique',
      ledgerTitle: 'Historique local des licences émises',
      ledgerSub: 'Archive locale pour copie ou ré-exportation rapide.',
      ledgerSearchPlaceholder: 'Rechercher par client ou ID...',
      colLicenseId: 'ID',
      colCustomer: 'Client',
      colServerId: 'Serveur',
      colDevices: 'Postes',
      colDate: 'Date',
      colActions: 'Actions',
      ledgerEmpty: 'Aucune licence émise enregistrée sur ce poste.',
      identityValidV2: 'Valide (v2 liée TPM/CNG)',
      identityValidV1: 'Valide (v1 empreinte seule)',
      keyCopiedMsg: 'Clé d’activation copiée dans le presse-papiers.',
      exportedMsg: 'Fichier licence exporté avec succès.',
      vaultImportedMsg: 'Clé privée importée et chiffrée dans le coffre-fort.',
      vaultClearedMsg: 'Clé privée supprimée du coffre-fort.',
      yesMatch: 'Correspond aux clients',
      noMatch: 'Non concordante',
      configuredYes: 'Configurée',
      configuredNo: 'Absente',
      copyAction: 'Copier',
      exportAction: 'Exporter',
      deleteAction: 'Supprimer',
    },
  };

  let currentLang = 'ar';
  let currentView = 'issue';
  let lastIssuedSummary = null;
  let generatedPairCache = null;
  let ledgerEntries = [];
  let vaultStatus = null;

  const $ = (id) => document.getElementById(id);

  function t(key) {
    return (STRINGS[currentLang] && STRINGS[currentLang][key]) || STRINGS.ar[key] || key;
  }

  function showToast(type, message) {
    const el = $('toastBanner');
    el.textContent = message;
    el.className = `toast-banner ${type}`;
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      el.classList.add('hidden');
    }, 3500);
  }

  function applyTranslations() {
    document.documentElement.lang = currentLang;
    document.documentElement.dir = currentLang === 'ar' ? 'rtl' : 'ltr';
    $('toggleLangBtn').textContent = currentLang === 'ar' ? 'Français' : 'العربية';

    document.querySelectorAll('[data-i18n]').forEach((node) => {
      const key = node.getAttribute('data-i18n');
      if (key) node.textContent = t(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((node) => {
      const key = node.getAttribute('data-i18n-placeholder');
      if (key) node.setAttribute('placeholder', t(key));
    });

    updatePageHeaderTitle();
    renderVaultStatus();
    renderLedger();
  }

  function updatePageHeaderTitle() {
    const titleKey =
      currentView === 'issue'
        ? 'issuePageTitle'
        : currentView === 'verify'
          ? 'verifyPageTitle'
          : 'vaultPageTitle';
    $('pageTitle').textContent = t(titleKey);
  }

  function switchView(viewName) {
    currentView = viewName;
    document.querySelectorAll('.nav-link').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view') === viewName);
    });
    ['issue', 'verify', 'vault'].forEach((v) => {
      $(`view-${v}`).classList.toggle('hidden', v !== viewName);
    });
    updatePageHeaderTitle();
  }

  function renderVaultStatus() {
    if (!vaultStatus) return;
    const sbVal = $('sidebarVaultValue');
    const missingAlert = $('vaultMissingAlert');

    if (vaultStatus.configured && vaultStatus.matchesClientApp) {
      sbVal.textContent = t('vaultReady');
      sbVal.className = 'meta-value ok';
      missingAlert.classList.add('hidden');
    } else if (vaultStatus.configured && !vaultStatus.matchesClientApp) {
      sbVal.textContent = t('vaultMismatch');
      sbVal.className = 'meta-value warn';
      missingAlert.classList.add('hidden');
    } else {
      sbVal.textContent = t('vaultMissing');
      sbVal.className = 'meta-value warn';
      missingAlert.classList.remove('hidden');
    }

    $('vaultConfiguredDd').textContent = vaultStatus.configured ? t('configuredYes') : t('configuredNo');
    $('vaultProtectionDd').textContent = vaultStatus.protection || '—';
    $('vaultKeyFpDd').textContent = vaultStatus.keyFingerprint || '—';
    $('vaultClientMatchDd').textContent = vaultStatus.configured
      ? vaultStatus.matchesClientApp
        ? t('yesMatch')
        : `${t('noMatch')} (expected ${vaultStatus.expectedFingerprint || ''})`
      : '—';
  }

  async function refreshVaultStatus() {
    vaultStatus = await window.licenseStudio.getVaultStatus();
    renderVaultStatus();
  }

  async function refreshLedger() {
    ledgerEntries = await window.licenseStudio.listLedger();
    renderLedger();
  }

  function renderLedger() {
    const body = $('ledgerTableBody');
    const empty = $('ledgerEmptyState');
    const query = ($('ledgerSearchInput').value || '').trim().toLowerCase();

    const filtered = ledgerEntries.filter((row) => {
      if (!query) return true;
      return (
        String(row.customerName || '').toLowerCase().includes(query) ||
        String(row.licenseId || '').toLowerCase().includes(query) ||
        String(row.serverFingerprint || '').toLowerCase().includes(query) ||
        String(row.deviceKeyId || '').toLowerCase().includes(query)
      );
    });

    body.innerHTML = '';
    if (filtered.length === 0) {
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    filtered.forEach((item) => {
      const tr = document.createElement('tr');

      const tdId = document.createElement('td');
      tdId.className = 'mono-text tabular-nums';
      tdId.textContent = item.licenseId || '—';

      const tdCust = document.createElement('td');
      tdCust.textContent = item.customerName || '—';

      const tdSrv = document.createElement('td');
      tdSrv.className = 'mono-text';
      tdSrv.dir = 'ltr';
      tdSrv.textContent = item.deviceKeyId
        ? `${item.serverFingerprint} · ${item.deviceKeyId}`
        : item.serverFingerprint || '—';

      const tdDev = document.createElement('td');
      tdDev.className = 'mono-text tabular-nums';
      tdDev.textContent = String(item.maxDevices || 4);

      const tdDate = document.createElement('td');
      tdDate.className = 'mono-text tabular-nums';
      tdDate.dir = 'ltr';
      tdDate.textContent = item.issuedAt ? item.issuedAt.slice(0, 10) : '—';

      const tdActions = document.createElement('td');
      tdActions.className = 'action-row';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-inline';
      copyBtn.textContent = t('copyAction');
      copyBtn.addEventListener('click', async () => {
        await window.licenseStudio.copyText(item.activationKey);
        showToast('success', t('keyCopiedMsg'));
      });

      const expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'btn-inline';
      expBtn.textContent = t('exportAction');
      expBtn.addEventListener('click', async () => {
        const res = await window.licenseStudio.exportLicenseFile(item);
        if (!res.canceled) showToast('success', t('exportedMsg'));
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-inline danger';
      delBtn.textContent = t('deleteAction');
      delBtn.addEventListener('click', async () => {
        ledgerEntries = await window.licenseStudio.deleteLedgerEntry(item.licenseId);
        renderLedger();
      });

      tdActions.append(copyBtn, expBtn, delBtn);
      tr.append(tdId, tdCust, tdSrv, tdDev, tdDate, tdActions);
      body.appendChild(tr);
    });
  }

  async function inspectIdentityLive() {
    const raw = $('serverIdentityInput').value.trim();
    const preview = $('identityPreview');
    if (!raw) {
      preview.classList.add('hidden');
      preview.textContent = '';
      return;
    }
    const res = await window.licenseStudio.inspectIdentity(raw);
    preview.classList.remove('hidden');
    if (res.ok && res.data) {
      const d = res.data;
      preview.className = 'identity-preview ok mono-text';
      const label = d.dkid ? t('identityValidV2') : t('identityValidV1');
      preview.textContent = d.dkid
        ? `${label} — ${d.serverFingerprint} · ${d.dkid}`
        : `${label} — ${d.serverFingerprint}`;
    } else {
      preview.className = 'identity-preview err';
      preview.textContent = res.error || 'Invalid identifier';
    }
  }

  function renderIssuedResult(summary) {
    lastIssuedSummary = summary;
    $('issuedEmptyState').classList.add('hidden');
    $('issuedResultContent').classList.remove('hidden');
    $('resLicenseId').textContent = summary.licenseId;
    $('resCustomer').textContent = summary.customerName;
    $('resFingerprint').textContent = summary.serverFingerprint;
    $('resDeviceKey').textContent = summary.deviceKeyId || 'Legacy v1';
    $('resMaxDevices').textContent = String(summary.maxDevices);
    $('resIssuedAt').textContent = summary.issuedAt.replace('T', ' ').slice(0, 19) + ' UTC';
    $('resKeyOutput').value = summary.activationKey;
  }

  function wireEvents() {
    document.querySelectorAll('.nav-link').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
    });

    $('toggleLangBtn').addEventListener('click', () => {
      currentLang = currentLang === 'ar' ? 'fr' : 'ar';
      applyTranslations();
    });

    $('headerVaultShortcut').addEventListener('click', () => switchView('vault'));
    $('goToVaultBtn').addEventListener('click', () => switchView('vault'));

    $('serverIdentityInput').addEventListener('input', () => {
      void inspectIdentityLive();
    });

    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-devices');
        $('maxDevicesInput').value = val;
        document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    $('maxDevicesInput').addEventListener('input', () => {
      const val = $('maxDevicesInput').value;
      document.querySelectorAll('.preset-btn').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-devices') === val);
      });
    });

    $('issueForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await window.licenseStudio.issueLicense({
          customerName: $('customerNameInput').value,
          serverIdentity: $('serverIdentityInput').value,
          maxDevices: Number.parseInt($('maxDevicesInput').value, 10),
          notes: $('notesInput').value,
        });
        ledgerEntries = res.ledger;
        renderIssuedResult(res.issued.summary);
        renderLedger();
        showToast('success', `${res.issued.summary.licenseId}`);
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : String(err));
      }
    });

    $('copyIssuedKeyBtn').addEventListener('click', async () => {
      if (!lastIssuedSummary) return;
      await window.licenseStudio.copyText(lastIssuedSummary.activationKey);
      showToast('success', t('keyCopiedMsg'));
    });

    $('exportIssuedFileBtn').addEventListener('click', async () => {
      if (!lastIssuedSummary) return;
      const res = await window.licenseStudio.exportLicenseFile(lastIssuedSummary);
      if (!res.canceled) {
        showToast('success', t('exportedMsg'));
      }
    });

    $('verifyForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const box = $('verifyResultBox');
      try {
        const res = await window.licenseStudio.verifyLicense({
          activationKey: $('verifyKeyInput').value,
          expectedIdentity: $('verifyIdentityInput').value,
        });
        box.classList.remove('hidden');
        if (res.valid) {
          box.className = 'verify-result valid mono-text';
          box.textContent = `${res.message}\n${JSON.stringify(res.payload, null, 2)}`;
        } else {
          box.className = 'verify-result invalid';
          box.textContent = `${res.reason}: ${res.message}`;
        }
      } catch (err) {
        box.classList.remove('hidden');
        box.className = 'verify-result invalid';
        box.textContent = err instanceof Error ? err.message : String(err);
      }
    });

    $('importPemFileBtn').addEventListener('click', async () => {
      try {
        const res = await window.licenseStudio.importPrivateKeyFile();
        if (!res.canceled) {
          vaultStatus = res.status;
          renderVaultStatus();
          showToast('success', t('vaultImportedMsg'));
        }
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : String(err));
      }
    });

    $('togglePastePemBtn').addEventListener('click', () => {
      $('pastePemDrawer').classList.toggle('hidden');
    });

    $('savePastedPemBtn').addEventListener('click', async () => {
      try {
        const res = await window.licenseStudio.importPrivateKeyPem($('pastePemInput').value);
        vaultStatus = res.status;
        $('pastePemInput').value = '';
        $('pastePemDrawer').classList.add('hidden');
        renderVaultStatus();
        showToast('success', t('vaultImportedMsg'));
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : String(err));
      }
    });

    $('generateKeypairBtn').addEventListener('click', async () => {
      generatedPairCache = await window.licenseStudio.generateKeypair();
      $('generatedPublicTs').value = generatedPairCache.publicTsSnippet;
      $('generatedPairDrawer').classList.remove('hidden');
    });

    $('saveGenPrivBtn').addEventListener('click', async () => {
      if (!generatedPairCache) return;
      try {
        const saveRes = await window.licenseStudio.savePrivateKeyFile(generatedPairCache.privateKeyPem);
        if (saveRes.canceled) return;
        const impRes = await window.licenseStudio.importPrivateKeyPem(generatedPairCache.privateKeyPem);
        vaultStatus = impRes.status;
        renderVaultStatus();
        showToast('success', t('vaultImportedMsg'));
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : String(err));
      }
    });

    $('copyGenPubBtn').addEventListener('click', async () => {
      if (!generatedPairCache) return;
      await window.licenseStudio.copyText(generatedPairCache.publicTsSnippet);
      showToast('success', t('keyCopiedMsg'));
    });

    $('clearVaultBtn').addEventListener('click', async () => {
      vaultStatus = await window.licenseStudio.clearVaultKey();
      renderVaultStatus();
      showToast('success', t('vaultClearedMsg'));
    });

    $('ledgerSearchInput').addEventListener('input', () => renderLedger());
  }

  async function init() {
    wireEvents();
    await Promise.all([refreshVaultStatus(), refreshLedger()]);
    applyTranslations();
  }

  void init();
})();
