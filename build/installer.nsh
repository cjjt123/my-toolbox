; Remember which folder this installer ran from: My Toolbox checks it for newer builds (latest.yml)
; and shows an Update button when one appears.
!ifndef BUILD_UNINSTALLER
!macro customInstall
  CreateDirectory "$APPDATA\My Toolbox"
  FileOpen $0 "$APPDATA\My Toolbox\update-source.txt" w
  FileWriteWord $0 0xFEFF
  FileWriteUTF16LE $0 "$EXEDIR"
  FileClose $0
!macroend
!endif
