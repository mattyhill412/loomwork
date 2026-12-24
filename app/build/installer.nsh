# Loomwork installer additions. electron-builder includes build/installer.nsh automatically.

# Loomwork was called Greenlight Studio up to 0.9.5. The appId (and so the uninstall entry) is unchanged, so the new
# installer upgrades the old install in place: it runs the old uninstaller (which removes the old files and the old
# "Greenlight Studio" shortcuts, and never the profile) and then creates the Loomwork shortcuts.
# The one thing it would keep is the old install folder (...\Programs\Greenlight Studio, read from the registry), and
# the directory page would then add \Loomwork under it. Install into a Loomwork folder next to it instead.
!macro customInit
  ${GetFileName} "$INSTDIR" $R0
  ${if} $R0 == "Greenlight Studio"
    ${GetParent} "$INSTDIR" $R1
    StrCpy $INSTDIR "$R1\${APP_FILENAME}"
  ${endIf}
!macroend
