# Run through a single raw USB stream only after the PC user requests 144 Hz.
# On this Xiaomi Pad 7 Pro, "Up to 144 Hz" is stored as 120. Leave both the
# user's selection and the OS minimum untouched. Never poll or enforce a rate.
[ "$(getprop ro.product.manufacturer)" = Xiaomi ] || exit 1
[ "$(getprop ro.product.device)" = muyu ] || exit 1
[ "$(getprop ro.build.version.sdk)" = 36 ] || exit 1
[ "$(am get-current-user)" = 0 ] || exit 1
[ "$(settings get global low_power)" = 0 ] || exit 1
peak=$(settings get system peak_refresh_rate)
user=$(settings get secure user_refresh_rate)
case "$peak/$user" in
  120/120|120.0/120|144/144|144.0/144) ;;
  *) exit 1 ;;
esac
original=$(settings get secure miui_refresh_rate)
case "$original" in
  60|90|120) ;;
  *) exit 1 ;;
esac
focus() {
  dumpsys window displays | grep -F 'mCurrentFocus=Window{' | grep -F ' u0 com.codexswitch.mobile/'
}
window=$(focus)
case "$window" in
  *' u0 com.codexswitch.mobile/.MainActivity}'|*' u0 com.codexswitch.mobile/com.codexswitch.mobile.MainActivity}') ;;
  *) exit 1 ;;
esac
component=${window#* u0 }
package=${component%%/*}
owner=$(pidof "$package") || exit 1
dumpsys SurfaceFlinger --list | grep -F 'SurfaceView[com.codexswitch.mobile/' | grep -Fq '](BLAST)' || exit 1
same_activity() {
  current=$(focus)
  [ "${current#* u0 }" = "$component" ] && [ "$(pidof "$package")" = "$owner" ]
}
restore() {
  # Dismissing the full-screen dialog returns focus to a different window
  # in the same activity. Never change another app's rate, or a new process.
  [ "$(am get-current-user)" = 0 ] &&
    [ "$(settings get secure user_refresh_rate)" = "$user" ] &&
    [ "$(settings get system peak_refresh_rate)" = "$peak" ] &&
    [ "$(settings get secure miui_refresh_rate)" = 144 ] &&
    same_activity &&
    settings put secure miui_refresh_rate "$original"
}
[ "$(focus)" = "$window" ] || exit 1
[ "$(settings get secure miui_refresh_rate)" = "$original" ] || exit 1
trap restore EXIT
trap 'exit 0' HUP INT TERM
settings put secure miui_refresh_rate 144 || exit 1
[ "$(settings get secure miui_refresh_rate)" = 144 ] || exit 1
printf 'OKAY'
while IFS= read -r -t 8 pulse && [ "$pulse" = keep ]; do :; done
