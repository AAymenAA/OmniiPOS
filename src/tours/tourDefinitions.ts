import type { NavPage } from '../components/Layout';
import type { Language, PermissionKey, TourId, UserRole } from '../types/omnipos';

export type TourPlacement = 'top' | 'bottom' | 'start' | 'end' | 'center';

export interface BilingualText {
  ar: string;
  fr: string;
}

export interface TourStepDefinition {
  id: string;
  page?: NavPage;
  targetSelector: string;
  placement: TourPlacement;
  requiredPerm?: PermissionKey;
  roles?: UserRole[];
  title: BilingualText;
  description: BilingualText;
  /** Optional role-specific override for step copy when same UI serves different privileges */
  cashierDescription?: BilingualText;
}

export interface TourDefinition {
  id: TourId;
  requiredPerm?: PermissionKey;
  defaultPage?: NavPage;
  title: BilingualText;
  subtitle: BilingualText;
  badge: BilingualText;
  steps: TourStepDefinition[];
}

export const TOUR_DEFINITIONS: TourDefinition[] = [
  {
    id: 'welcome',
    title: {
      ar: 'الجولة التعريفية بالنظام',
      fr: 'Visite guidée de bienvenue',
    },
    subtitle: {
      ar: 'تعرّف على واجهة OmniPOS والأقسام المتاحة حسب صلاحيات حسابك.',
      fr: 'Découvrez l’interface OmniPOS et les modules accessibles selon votre rôle.',
    },
    badge: {
      ar: 'الترحيب والبداية',
      fr: 'Bienvenue',
    },
    steps: [
      {
        id: 'welcome-sidebar',
        targetSelector: '[data-tour="sidebar-nav"]',
        placement: 'end',
        title: {
          ar: 'القائمة الجانبية للتنقل',
          fr: 'Menu de navigation latéral',
        },
        description: {
          ar: 'من هنا تنتقل بسرعة بين أقسام النظام المتاحة لصلاحياتك مثل نقطة البيع، المنتجات، المخزون، الفواتير والتقارير دون التأثير على البيانات.',
          fr: 'Naviguez rapidement entre les modules autorisés pour votre profil : Caisse POS, Produits, Stock, Factures et Rapports.',
        },
        cashierDescription: {
          ar: 'تُظهر القائمة الجانبية الأقسام المخصصة لعمل الكاشير فقط: نقطة البيع، الفواتير، عرض المنتجات، المرتجعات، والصندوق.',
          fr: 'Le menu latéral affiche uniquement les écrans dédiés au caissier : Caisse (POS), Factures, Produits, Retours et Caisse/Session.',
        },
      },
      {
        id: 'welcome-topbar',
        targetSelector: '[data-tour="topbar-controls"]',
        placement: 'bottom',
        title: {
          ar: 'اللغة، المظهر وملء الشاشة',
          fr: 'Langue, thème et plein écran',
        },
        description: {
          ar: 'بدّل فوراً بين العربية (RTL) والفرنسية، فعّل الوضع الليلي أو وضع ملء الشاشة، وتحقق من اسم المستخدم وصلاحيته.',
          fr: 'Basculez instantanément entre le français et l’arabe (RTL), activez le mode sombre ou plein écran et vérifiez votre session.',
        },
      },
      {
        id: 'welcome-cash-status',
        targetSelector: '[data-tour="sidebar-cash-status"]',
        placement: 'end',
        title: {
          ar: 'مؤشر حالة صندوق النقد',
          fr: 'Statut en direct de la caisse',
        },
        description: {
          ar: 'يعرض هذا المؤشر ما إذا كانت جلسة الصندوق مفتوحة أم مغلقة مع الرصيد النقدي المتوقع لحظياً. فتح الصندوق ضروري قبل تسجيل المبيعات.',
          fr: 'Indique si une session de caisse est ouverte ou fermée avec le montant attendu en temps réel. Ouvrir la caisse est requis avant toute vente.',
        },
      },
      {
        id: 'welcome-dashboard-kpis',
        page: 'dashboard',
        targetSelector: '[data-tour="dashboard-kpis"]',
        placement: 'bottom',
        requiredPerm: 'dashboard.view',
        title: {
          ar: 'مؤشرات الأداء المالي',
          fr: 'Indicateurs clés de performance',
        },
        description: {
          ar: 'راقب إجمالي المبيعات، المرتجعات، صافي المبيعات، المشتريات المدفوعة، المصاريف والربح الإجمالي ضمن الفترة الزمنية المختارة.',
          fr: 'Suivez le chiffre d’affaires, les retours, les ventes nettes, les achats payés, les dépenses et la marge brute sur la période choisie.',
        },
      },
      {
        id: 'welcome-pos-shortcut',
        targetSelector: '[data-tour="nav-pos"]',
        placement: 'end',
        requiredPerm: 'pos.sell',
        title: {
          ar: 'نقطة البيع السريعة (POS)',
          fr: 'Point de Vente rapide (POS)',
        },
        description: {
          ar: 'شاشة الكاشير اليومية لقراءة الباركود، بيع المنتجات بالوحدة أو الحزمة، وطباعة الوصولات الحرارية.',
          fr: 'L’écran d’encaissement quotidien pour scanner les codes-barres, vendre à l’unité ou en pack et imprimer les tickets.',
        },
      },
      {
        id: 'welcome-products-shortcut',
        targetSelector: '[data-tour="nav-products"]',
        placement: 'end',
        requiredPerm: 'products.view',
        title: {
          ar: 'دليل المنتجات والأسعار',
          fr: 'Catalogue des produits',
        },
        description: {
          ar: 'استعرض المنتجات، ابحث بالاسم أو الباركود، وأضف منتجات جديدة أو استورد ملفات CSV حسب صلاحيتك.',
          fr: 'Consultez les articles, recherchez par nom ou code-barres et gérez le catalogue ou l’import CSV selon vos droits.',
        },
        cashierDescription: {
          ar: 'يمكنك البحث عن أي منتج بالاسم أو قارئ الباركود للتحقق من سعره وكميته المتوفرة دون تعديل الأسعار.',
          fr: 'Recherchez n’importe quel article par nom ou code-barres pour vérifier son prix et son stock disponible en lecture seule.',
        },
      },
      {
        id: 'welcome-inventory-shortcut',
        targetSelector: '[data-tour="nav-inventory"]',
        placement: 'end',
        requiredPerm: 'inventory.view',
        title: {
          ar: 'مراقبة المخزون والتنبيهات',
          fr: 'Contrôle du stock et alertes',
        },
        description: {
          ar: 'تابع تقييم المخزون بالتكلفة وسعر البيع، وافحص المنتجات الناقصة وسجل حركات المخزون الدائم.',
          fr: 'Surveillez la valorisation du stock, filtrez les ruptures ou seuils bas et consultez le journal permanent des mouvements.',
        },
      },
      {
        id: 'welcome-invoices-shortcut',
        targetSelector: '[data-tour="nav-invoices"]',
        placement: 'end',
        requiredPerm: 'invoices.view',
        title: {
          ar: 'سجل الفواتير وإعادة الطباعة',
          fr: 'Historique des factures',
        },
        description: {
          ar: 'راجع جميع فواتير المبيعات المسجلة، وابحث برقم الفاتورة أو الكاشير لإعادة معاينة الوصل الحراري أو طباعته.',
          fr: 'Consultez les ventes enregistrées par numéro ou caissier et réimprimez n’importe quel ticket thermique.',
        },
      },
      {
        id: 'welcome-reports-shortcut',
        targetSelector: '[data-tour="nav-reports"]',
        placement: 'end',
        requiredPerm: 'reports.view',
        title: {
          ar: 'التقارير المالية والتصدير',
          fr: 'Rapports analytiques et export',
        },
        description: {
          ar: 'احصل على تقارير المبيعات، الأرباح، المخزون، المشتريات، المصاريف والصندوق مع التصدير إلى Excel.',
          fr: 'Analysez ventes, bénéfices, stock, achats, dépenses et caisse, avec export Excel (.xlsx).',
        },
      },
      {
        id: 'welcome-help-center',
        page: 'about',
        targetSelector: '[data-tour="help-tour-center"]',
        placement: 'bottom',
        title: {
          ar: 'إعادة تشغيل الجولات في أي وقت',
          fr: 'Relancer un guide à tout moment',
        },
        description: {
          ar: 'من قسم "حول النظام والمساعدة" يمكنك تشغيل جولة مخصصة لكل قسم (المبيعات، المنتجات، المخزون، الفواتير، التقارير) أو إعادة ضبط التقدم المحلي.',
          fr: 'Depuis cette section Aide, vous pouvez lancer ou relancer chaque visite guidée par module et suivre votre progression enregistrée localement.',
        },
      },
    ],
  },
  {
    id: 'pos',
    requiredPerm: 'pos.sell',
    defaultPage: 'pos',
    title: {
      ar: 'جولة المبيعات ونقطة البيع (POS)',
      fr: 'Guide des ventes & Caisse (POS)',
    },
    subtitle: {
      ar: 'شرح عملي لكيفية مسح الباركود، تعديل الكميات، وإتمام البيع دون تنفيذ عمليات فعلية.',
      fr: 'Découvrez le scan code-barres, le panier, le pavé numérique et l’encaissement sans modifier vos données.',
    },
    badge: {
      ar: 'المبيعات POS',
      fr: 'Ventes POS',
    },
    steps: [
      {
        id: 'pos-search',
        page: 'pos',
        targetSelector: '[data-tour="pos-search"]',
        placement: 'bottom',
        title: {
          ar: 'قارئ الباركود والبحث السريع [F1]',
          fr: 'Lecteur code-barres & recherche [F1]',
        },
        description: {
          ar: 'امسح باركود الوحدة أو الحزمة بقارئ USB أو اكتب اسم المنتج هنا ثم اضغط Enter لإضافته تلقائياً إلى سلة البيع.',
          fr: 'Scannez le code-barres unité/pack avec votre douchette USB ou saisissez un nom d’article puis validez avec Entrée.',
        },
      },
      {
        id: 'pos-products-area',
        page: 'pos',
        targetSelector: '[data-tour="pos-products-card"]',
        placement: 'top',
        title: {
          ar: 'المنتجات السريعة والتصنيف',
          fr: 'Grille des produits sans code-barres',
        },
        description: {
          ar: 'تظهر هنا المنتجات التي لا تحمل باركود مصنفة حسب الفئة مع أزرار الفرز وتبديل العرض (شبكة أو قائمة) لإضافتها بنقرة واحدة.',
          fr: 'Retrouvez ici les articles sans code-barres classés par catégorie, avec tri et bascule grille/liste pour un ajout en un clic.',
        },
      },
      {
        id: 'pos-cart',
        page: 'pos',
        targetSelector: '[data-tour="pos-cart"]',
        placement: 'start',
        title: {
          ar: 'فاتورة البيع وتعديل الكميات',
          fr: 'Panier de vente & quantités',
        },
        description: {
          ar: 'تُحسب أسعار الوحدة والحزمة تلقائياً عند تغيير الكمية (+ / -). لحماية الأسعار، يظهر مؤشر قفل السعر للكاشير أثناء البيع.',
          fr: 'Les tarifs unité/pack se calculent automatiquement selon la quantité (+ / -). Les prix restent protégés contre les modifications en caisse.',
        },
      },
      {
        id: 'pos-keypad',
        page: 'pos',
        targetSelector: '[data-tour="pos-keypad"]',
        placement: 'top',
        title: {
          ar: 'لوحة المفاتيح الرقمية المدمجة',
          fr: 'Pavé numérique intégré',
        },
        description: {
          ar: 'بدّل بين إدخال الباركود يدوياً أو تعديل كمية السطر المحدد في السلة باللمس أو الماوس بسرعة.',
          fr: 'Basculez entre la saisie manuelle d’un code-barres et l’ajustement rapide de la quantité de la ligne sélectionnée.',
        },
      },
      {
        id: 'pos-checkout',
        page: 'pos',
        targetSelector: '[data-tour="pos-checkout-actions"]',
        placement: 'top',
        title: {
          ar: 'إتمام البيع [F9] / [F8]',
          fr: 'Encaissement [F9] / [F8]',
        },
        description: {
          ar: 'استخدم "بيع مع الطباعة [F9]" لإتمام البيع وعرض الفاتورة وطباعتها (اضغط F9 مجدداً للإغلاق)، أو "بيع بدون طباعة [F8]" للحفظ المباشر، و[F4] لإفراغ السلة.',
          fr: 'Utilisez « Avec impression [F9] » pour valider et afficher/imprimer le ticket (appuyez encore sur F9 pour fermer), « Sans impression [F8] » pour encaisser vite, ou [F4] pour vider.',
        },
      },
    ],
  },
  {
    id: 'products',
    requiredPerm: 'products.view',
    defaultPage: 'products',
    title: {
      ar: 'جولة إدارة المنتجات',
      fr: 'Guide du catalogue produits',
    },
    subtitle: {
      ar: 'البحث عن المنتجات، فحص الباركود، الفئات، والاستيراد الجماعي CSV.',
      fr: 'Recherche d’articles, lecture code-barres, catégories et import CSV en masse.',
    },
    badge: {
      ar: 'المنتجات',
      fr: 'Produits',
    },
    steps: [
      {
        id: 'products-search',
        page: 'products',
        targetSelector: '[data-tour="products-search"]',
        placement: 'bottom',
        title: {
          ar: 'البحث بالاسم والمرجع',
          fr: 'Recherche par nom ou référence',
        },
        description: {
          ar: 'ابحث فوراً في قائمة المنتجات باستخدام الاسم بالعربية أو الفرنسية أو الوصف.',
          fr: 'Filtrez instantanément le catalogue par désignation française, arabe ou description.',
        },
      },
      {
        id: 'products-barcode',
        page: 'products',
        targetSelector: '[data-tour="products-barcode"]',
        placement: 'bottom',
        title: {
          ar: 'البحث بقارئ الباركود',
          fr: 'Recherche par code-barres',
        },
        description: {
          ar: 'امسح باركود الوحدة أو الحزمة في هذا الحقل للعثور على البطاقة المطابقة فوراً.',
          fr: 'Scannez ou saisissez un code-barres unité ou pack pour isoler immédiatement l’article correspondant.',
        },
      },
      {
        id: 'products-category',
        page: 'products',
        targetSelector: '[data-tour="products-category"]',
        placement: 'bottom',
        title: {
          ar: 'التصفية حسب الفئة',
          fr: 'Filtrage par catégorie',
        },
        description: {
          ar: 'اختر فئة محددة لعرض منتجاتها فقط ومراقبة العدد الإجمالي للمنتجات المطابقة.',
          fr: 'Sélectionnez une catégorie pour restreindre la liste et consulter le compteur d’articles affichés.',
        },
      },
      {
        id: 'products-manage',
        page: 'products',
        targetSelector: '[data-tour="products-manage-actions"]',
        placement: 'bottom',
        requiredPerm: 'products.manage',
        title: {
          ar: 'إضافة منتج، الفئات واستيراد CSV',
          fr: 'Nouveau produit, catégories & import CSV',
        },
        description: {
          ar: 'أضف منتجاً جديداً بأسعار الوحدة والحزمة، أنشئ الفئات، أو استورد آلاف المنتجات عبر ملف CSV بضغطة واحدة.',
          fr: 'Créez un article (unité et pack), gérez vos catégories ou importez des milliers de références via CSV.',
        },
      },
      {
        id: 'products-table',
        page: 'products',
        targetSelector: '[data-tour="products-table"]',
        placement: 'top',
        title: {
          ar: 'جدول المنتجات والأسعار والمخزون',
          fr: 'Tableau du catalogue & stocks',
        },
        description: {
          ar: 'يعرض الباركود، سعر الشراء والبيع، الكمية المتوفرة وحالة التوفر، مع أزرار التعديل أو الأرشفة للمخوّلين.',
          fr: 'Affiche codes-barres, prix d’achat et de vente, stock disponible et statut, avec actions d’édition pour les profils autorisés.',
        },
        cashierDescription: {
          ar: 'يعرض هذا الجدول أسعار البيع، الباركود، والكمية المتوفرة لكل منتج للرجوع إليها بسرعة أثناء خدمة الزبائن.',
          fr: 'Ce tableau permet de vérifier rapidement les prix de vente, codes-barres et stocks disponibles sans droit de modification.',
        },
      },
    ],
  },
  {
    id: 'inventory',
    requiredPerm: 'inventory.view',
    defaultPage: 'inventory',
    title: {
      ar: 'جولة مراقبة المخزون',
      fr: 'Guide de gestion du stock',
    },
    subtitle: {
      ar: 'متابعة قيمة المخزون، تنبيهات النقص، وسجل حركات المخزون الدائم.',
      fr: 'Suivez la valorisation du stock, les alertes de seuil bas et le journal des mouvements.',
    },
    badge: {
      ar: 'المخزون',
      fr: 'Stock',
    },
    steps: [
      {
        id: 'inventory-valuation',
        page: 'inventory',
        targetSelector: '[data-tour="inventory-valuation"]',
        placement: 'bottom',
        title: {
          ar: 'تقييم المخزون وحالة النقص',
          fr: 'Valorisation & alertes de stock',
        },
        description: {
          ar: 'اعرف القيمة الإجمالية للمخزون بسعر التكلفة وبسعر البيع، بالإضافة إلى عدد المنتجات التي بلغت الحد الأدنى.',
          fr: 'Visualisez la valeur totale du stock au prix d’achat et au prix de vente, ainsi que le nombre d’articles en alerte.',
        },
      },
      {
        id: 'inventory-adjust',
        page: 'inventory',
        targetSelector: '[data-tour="inventory-adjust-btn"]',
        placement: 'bottom',
        requiredPerm: 'inventory.adjust',
        title: {
          ar: 'تعديل وجرد المخزون',
          fr: 'Ajustement manuel du stock',
        },
        description: {
          ar: 'يسمح لك بتسجيل إضافة، إنقاص، جرد فعلي، تالف أو مفقود مع توثيق السبب واسم المستخدم في سجل الحركات.',
          fr: 'Enregistrez une entrée, sortie, correction d’inventaire, perte ou casse avec traçabilité complète de l’opérateur.',
        },
      },
      {
        id: 'inventory-tabs',
        page: 'inventory',
        targetSelector: '[data-tour="inventory-tabs"]',
        placement: 'bottom',
        title: {
          ar: 'التبديل بين الرصيد الحالي وسجل الحركات',
          fr: 'Stock actuel vs Journal des mouvements',
        },
        description: {
          ar: 'استعرض الكميات الحالية في التبويب الأول، أو راجع كل حركة بيع وشراء ومرتجع وتعديل في سجل الحركات.',
          fr: 'Consultez les niveaux actuels dans le premier onglet ou l’historique détaillé de chaque mouvement dans le journal.',
        },
      },
      {
        id: 'inventory-filters',
        page: 'inventory',
        targetSelector: '[data-tour="inventory-filter-controls"]',
        placement: 'bottom',
        title: {
          ar: 'تصفية التنبيهات والبحث السريع',
          fr: 'Filtre alertes & recherche',
        },
        description: {
          ar: 'فعّل خيار "التنبيهات فقط" لإظهار المنتجات الناقصة أو المنتهية فوراً، أو ابحث باسم المنتج.',
          fr: 'Cochez « Alertes uniquement » pour isoler les produits sous le seuil minimum ou en rupture, ou recherchez un article.',
        },
      },
      {
        id: 'inventory-table',
        page: 'inventory',
        targetSelector: '[data-tour="inventory-table"]',
        placement: 'top',
        title: {
          ar: 'جدول المخزون وتواريخ الصلاحية',
          fr: 'Tableau des quantités & péremptions',
        },
        description: {
          ar: 'يوضح الكمية الحالية (بالأحمر عند النفاد والأصفر عند النقص)، الكمية التالفة، الحد الأدنى، وتاريخ انتهاء الصلاحية.',
          fr: 'Indique le stock disponible (rouge si rupture, ambre si bas), les quantités endommagées, le seuil minimal et la date d’expiration.',
        },
      },
    ],
  },
  {
    id: 'invoices',
    requiredPerm: 'invoices.view',
    defaultPage: 'invoices',
    title: {
      ar: 'جولة الفواتير والوصولات',
      fr: 'Guide des factures de vente',
    },
    subtitle: {
      ar: 'البحث في فواتير البيع ومعاينة أو إعادة طباعة الوصولات الحرارية.',
      fr: 'Recherchez une facture encaissée et réimprimez son ticket thermique.',
    },
    badge: {
      ar: 'الفواتير',
      fr: 'Factures',
    },
    steps: [
      {
        id: 'invoices-search',
        page: 'invoices',
        targetSelector: '[data-tour="invoices-search"]',
        placement: 'bottom',
        title: {
          ar: 'البحث برقم الفاتورة أو الكاشير',
          fr: 'Recherche par numéro ou caissier',
        },
        description: {
          ar: 'اكتب رقم الفاتورة أو اسم البائع لتصفية سجل المبيعات والوصول إلى العملية المطلوبة خلال ثوانٍ.',
          fr: 'Saisissez un numéro de facture ou le nom d’un caissier pour retrouver rapidement n’importe quelle transaction.',
        },
      },
      {
        id: 'invoices-table',
        page: 'invoices',
        targetSelector: '[data-tour="invoices-table"]',
        placement: 'top',
        title: {
          ar: 'تفاصيل الفواتير المسجلة',
          fr: 'Détails des factures enregistrées',
        },
        description: {
          ar: 'يعرض الجدول رقم الفاتورة، التاريخ والوقت، اسم الكاشير، المجموع، المبلغ المستلم والباقي.',
          fr: 'Consultez le numéro de facture, l’horodatage, le caissier, le total, le montant encaissé et la monnaie rendue.',
        },
      },
      {
        id: 'invoices-reprint',
        page: 'invoices',
        targetSelector: '[data-tour="invoices-actions-col"]',
        placement: 'bottom',
        title: {
          ar: 'معاينة وإعادة طباعة الوصل الحراري',
          fr: 'Aperçu et réimpression du ticket',
        },
        description: {
          ar: 'استخدم زر "إعادة الطباعة" في عمود العمليات لكل فاتورة لفتح نافذة الوصل الحراري (58mm أو 80mm) وطباعته دون أي تعديل على البيانات.',
          fr: 'Le bouton « Réimprimer » de chaque ligne ouvre le ticket thermique (58mm ou 80mm) prêt à imprimer sans altérer la vente.',
        },
      },
    ],
  },
  {
    id: 'reports',
    requiredPerm: 'reports.view',
    defaultPage: 'reports',
    title: {
      ar: 'جولة التقارير والتحليلات',
      fr: 'Guide des rapports & exports',
    },
    subtitle: {
      ar: 'تحليل المبيعات والأرباح والمخزون وتصدير البيانات إلى Excel.',
      fr: 'Analysez ventes, marges, stock et caisse, puis exportez vers Excel.',
    },
    badge: {
      ar: 'التقارير',
      fr: 'Rapports',
    },
    steps: [
      {
        id: 'reports-filters',
        page: 'reports',
        targetSelector: '[data-tour="reports-filters"]',
        placement: 'bottom',
        title: {
          ar: 'فلاتر الفترة والفئة والمورد',
          fr: 'Filtres par période, catégorie et fournisseur',
        },
        description: {
          ar: 'حدد تاريخ البداية والنهاية مع إمكانية التصفية حسب فئة المنتجات أو المورد لتحديث جميع التقارير تلقائياً.',
          fr: 'Choisissez la plage de dates et filtrez optionnellement par catégorie ou fournisseur pour actualiser les tableaux.',
        },
      },
      {
        id: 'reports-export',
        page: 'reports',
        targetSelector: '[data-tour="reports-export"]',
        placement: 'bottom',
        requiredPerm: 'reports.export',
        title: {
          ar: 'التصدير إلى Excel',
          fr: 'Export Excel (.xlsx)',
        },
        description: {
          ar: 'صدّر جميع أوراق التقرير إلى ملف Excel جاهز للتحليل بضغطة واحدة.',
          fr: 'Exportez l’ensemble des onglets dans un classeur Excel multi-feuilles prêt pour l’analyse.',
        },
      },
      {
        id: 'reports-tabs',
        page: 'reports',
        targetSelector: '[data-tour="reports-tabs"]',
        placement: 'bottom',
        title: {
          ar: 'أقسام التقارير السبعة',
          fr: 'Les 7 catégories de rapports',
        },
        description: {
          ar: 'تنقّل بين تقارير المبيعات، الأرباح، المخزون، المشتريات، المصاريف، الصندوق وتقارير الجلسات.',
          fr: 'Basculez entre les rapports Ventes, Bénéfices, Stock, Achats, Dépenses, Caisse et Rapports des sessions.',
        },
      },
      {
        id: 'reports-content',
        page: 'reports',
        targetSelector: '[data-tour="reports-content"]',
        placement: 'top',
        title: {
          ar: 'الجداول التحليلية التفصيلية',
          fr: 'Tableaux analytiques détaillés',
        },
        description: {
          ar: 'اعرض المبيعات حسب المنتج والفئة والكاشير وتابع تكلفة البضاعة والربح الإجمالي بدقة.',
          fr: 'Consultez la ventilation par produit, catégorie et caissier, ainsi que le coût des marchandises et la marge brute.',
        },
      },
    ],
  },
];

export function isTourAvailableForPermissions(
  tour: TourDefinition,
  hasPerm: (perm: PermissionKey) => boolean,
  role?: UserRole
): boolean {
  if (tour.requiredPerm && !hasPerm(tour.requiredPerm)) {
    return false;
  }
  const steps = getFilteredTourSteps(tour, hasPerm, role);
  return steps.length > 0;
}

export function getFilteredTourSteps(
  tour: TourDefinition,
  hasPerm: (perm: PermissionKey) => boolean,
  role?: UserRole
): TourStepDefinition[] {
  return tour.steps.filter((step) => {
    if (step.requiredPerm && !hasPerm(step.requiredPerm)) return false;
    if (step.roles && role && !step.roles.includes(role)) return false;
    return true;
  });
}

export function getLocalizedStepCopy(
  step: TourStepDefinition,
  lang: Language,
  role?: UserRole
): { title: string; description: string } {
  const title = step.title[lang];
  const useCashier = role === 'cashier' && step.cashierDescription;
  const description = useCashier ? step.cashierDescription![lang] : step.description[lang];
  return { title, description };
}

export function getTourDefinition(tourId: TourId): TourDefinition | undefined {
  return TOUR_DEFINITIONS.find((t) => t.id === tourId);
}
