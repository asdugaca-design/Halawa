!macro customInstall
  ; Allow restaurant customer phones & kitchen tablets on local Wi-Fi to reach embedded LAN server (Port 80 primary + 8787 fallback)
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Nuzum POS Local LAN Server"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Nuzum POS Local LAN Server" dir=in action=allow protocol=TCP localport=80,8787 profile=private,domain enable=yes'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Nuzum POS Local LAN Server"'
!macroend
