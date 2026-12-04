; OmniPOS Windows NSIS custom uninstaller script
; Ensures clean full-uninstall removal of local database, storage, and settings in userData
; while preserving all data on application updates and requiring separate confirmation for license files.

!macro customUnInstall
  ; Preserve all user data when running as part of an application update
  ${if} ${isUpdated}
    Goto omnipos_done
  ${endIf}

  ; Clear confirmation before permanently deleting local data on full uninstall
  MessageBox MB_YESNO|MB_ICONEXCLAMATION "Supprimer définitivement la base de données locale, les factures, les produits, le stock et les paramètres d'OmniPOS ?$\r$\n$\r$\nهل تريد حذف قاعدة البيانات المحلية وجميع الفواتير والمنتجات والمخزون والإعدادات نهائياً؟" /SD IDYES IDNO omnipos_skip_data IDYES omnipos_wipe_data

  omnipos_wipe_data:
    ; Remove local SQLite DB, backups, Chromium Local Storage, IndexedDB, Session Storage, Cache, and settings
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\data"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\backups"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\Local Storage"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\Session Storage"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\IndexedDB"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\Cache"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\Code Cache"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\GPUCache"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\DawnGraphiteCache"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\DawnWebGPUCache"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\Network"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\blob_storage"
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\Shared Dictionary"
      Delete "$APPDATA\${APP_PRODUCT_FILENAME}\omnipos-tour-progress.json"
      Delete "$APPDATA\${APP_PRODUCT_FILENAME}\Preferences"
      Delete "$APPDATA\${APP_PRODUCT_FILENAME}\Local State"
      Delete "$APPDATA\${APP_PRODUCT_FILENAME}\Cookies"
      Delete "$APPDATA\${APP_PRODUCT_FILENAME}\Cookies-journal"
      RMDir /r "$LOCALAPPDATA\${APP_PRODUCT_FILENAME}"
    !endif

    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\data"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\backups"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\Local Storage"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\Session Storage"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\IndexedDB"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\Cache"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\Code Cache"
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}\GPUCache"
      Delete "$APPDATA\${APP_PACKAGE_NAME}\omnipos-tour-progress.json"
      Delete "$APPDATA\${APP_PACKAGE_NAME}\Preferences"
      Delete "$APPDATA\${APP_PACKAGE_NAME}\Local State"
    !endif

    ; Also remove any legacy local data stored next to the executable
    RMDir /r "$INSTDIR\data"
    RMDir /r "$INSTDIR\backups"

    ; Independent confirmation before deleting any license or activation key files
    !ifdef APP_PRODUCT_FILENAME
      IfFileExists "$APPDATA\${APP_PRODUCT_FILENAME}\*license*" omnipos_ask_license 0
      IfFileExists "$APPDATA\${APP_PRODUCT_FILENAME}\*licence*" omnipos_ask_license 0
      IfFileExists "$APPDATA\${APP_PRODUCT_FILENAME}\*activation*" omnipos_ask_license 0
      IfFileExists "$APPDATA\${APP_PRODUCT_FILENAME}\*.lic" omnipos_ask_license omnipos_remove_empty_dir

      omnipos_ask_license:
        MessageBox MB_YESNO|MB_ICONQUESTION "Des fichiers de licence ou d'activation ont été détectés. Voulez-vous également supprimer la licence ?$\r$\n$\r$\nتم العثور على ملف الترخيص أو مفتاح التفعيل. هل تريد حذفه أيضاً؟" /SD IDNO IDNO omnipos_done IDYES omnipos_wipe_license

      omnipos_wipe_license:
        Delete "$APPDATA\${APP_PRODUCT_FILENAME}\*license*"
        Delete "$APPDATA\${APP_PRODUCT_FILENAME}\*licence*"
        Delete "$APPDATA\${APP_PRODUCT_FILENAME}\*activation*"
        Delete "$APPDATA\${APP_PRODUCT_FILENAME}\*.lic"
        RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\license"
        RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\licenses"
        RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}\activation"

      omnipos_remove_empty_dir:
        ; Removes userData root only if empty (preserves license files if user declined)
        RMDir "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif

  omnipos_skip_data:
  omnipos_done:
!macroend
