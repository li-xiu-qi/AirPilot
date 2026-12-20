const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const path = require("node:path");
const desktop = require("./desktop");
const { openWindowsApp } = require("./windows-apps");
let restoreFn = null;
function restore(h, cmd) {
  if (process.platform !== "win32") throw Error("微信文件传输助手内置定位流程仅支持 Windows");
  if (!restoreFn)
    restoreFn = require("koffi")
      .load("user32.dll")
      .func("int ShowWindowAsync(uintptr_t,int)");
  return restoreFn(h, cmd);
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
// Only fixed scripts. Do not interpolate a transcript or return chat content.
async function query(script, signal) {
  const { stdout } = await promisify(execFile)(
    path.join(
      process.env.SystemRoot,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(
        "$ErrorActionPreference='Stop';" + script,
        "utf16le",
      ).toString("base64"),
    ],
    { windowsHide: true, timeout: 12000, signal },
  ).catch((e) => {
    if (process.env.AIRPILOT_DEBUG_LOCATOR)
      console.log(e.code, e.signal, e.stderr?.slice(0, 260));
    throw Error("微信窗口检查失败，请检查登录状态");
  });
  return stdout.trim();
}
const locate =
  String.raw`
$paths=foreach($base in @($env:ProgramFiles,` +
  "\${env:ProgramFiles(x86)}" +
  String.raw`)){
 foreach($exe in @('Tencent\Weixin\Weixin.exe','Tencent\WeChat\WeChat.exe')){if($base){Join-Path $base $exe}}
}
for($i=0;$i -lt $tries;$i++){
 $wins=@(Get-Process -Name Weixin,WeChat -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowTitle -in @('微信','WeChat','Weixin') -and $_.Path -in $paths})
 if($wins.Count -gt 1){-1;break}; if($wins.Count -eq 1){[long]$wins[0].MainWindowHandle;break}
 Start-Sleep -Milliseconds 220
}`;
const ui = `
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$a=[Windows.Automation.AutomationElement]
$tree=[Windows.Automation.TreeScope]::Descendants
$root=$a::FromHandle([IntPtr]$handle)
function find($key,$value){
 $root.FindFirst($tree,[Windows.Automation.PropertyCondition]::new($key,$value))
}
function focused { [Windows.Automation.AutomationElement]::FocusedElement.Current.ProcessId -eq $root.Current.ProcessId }
$name='文件传输助手'
$box=$root.FindFirst($tree,[Windows.Automation.AndCondition]::new([Windows.Automation.PropertyCondition]::new($a::NameProperty,'搜索'),[Windows.Automation.PropertyCondition]::new($a::ControlTypeProperty,[Windows.Automation.ControlType]::Edit)))
if(!$box){'focus';return}
`;
const search =
  ui +
  `
$pattern=$box.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
if($pattern.Current.Value -notin @('',$name)){'busy';return}
$pattern.SetValue($name)
Start-Sleep -Milliseconds 1350
for($i=0;$i -lt 15;$i++){
 Start-Sleep -Milliseconds 420
 $item=find $a::AutomationIdProperty ('search_item_function_'+$name)
 if($item -and $item.Current.Name -eq $name -and $pattern.Current.Value -eq $name){
  $item.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
  Start-Sleep -Milliseconds 120
  $r=$item.Current.BoundingRectangle
  if($item.Current.IsOffscreen){'missing';return}
  $point=[Windows.Point]::new($r.X+72,$r.Y+$r.Height/2)
  $hit=$a::FromPoint($point)
  if($hit.Current.AutomationId -ne $item.Current.AutomationId){'missing';return}
  [int]$point.X
  [int]$point.Y
  return
 }
}
'missing'`;
async function wechat(p, helper, takeMouse = false) {
  let h = Number(await query("$tries=1;" + locate, p.signal));
  p.check();
  if (!h) {
    await openWindowsApp("wechat");
    p.check();
    h = Number(await query("$tries=16;" + locate, p.signal));
  }
  p.check();
  if (!Number.isSafeInteger(h) || h <= 0)
    throw Error("请先登录微信并只保留一个主窗口");
  restore(h, takeMouse ? 9 : 4);
  await delay(300);
  p.check();
  if (takeMouse) desktop.focus(h);
  const t = desktop.identify(h);
  if (t.h !== h || !/^Weixin$|^WeChat$/i.test(t.label))
    throw Error("请先切到微信窗口再试");
  if (!helper) return;
  const prefix = "$handle=[long]" + h + ";";
  const box = await query(
    prefix +
      ui +
      `
 $field=find $a::AutomationIdProperty 'chat_input_field'
 if($field -and $field.Current.Name -eq $name){'ok';return}
 $r=$box.Current.BoundingRectangle
 [int]($r.X+$r.Width/2)
 [int]($r.Y+$r.Height/2)`,
    p.signal,
  );
  p.check();
  if (box === "ok") return;
  if (!/^-?\d+\s+-?\d+$/.test(box)) throw Error("未找到微信搜索框");
  const [bx, by] = box.split(/\s+/).map(Number);
  if (takeMouse) desktop.apply(t, { action: "press", key: "ctrl+f" });
  else {
    const win = desktop.identify(h);
    if (
      win.pid !== t.pid ||
      win.x !== t.x ||
      win.y !== t.y ||
      win.w !== t.w ||
      win.height !== t.height ||
      bx < t.x ||
      bx >= t.x + t.w ||
      by < t.y ||
      by >= t.y + t.height
    )
      throw Error("微信窗口已变化");
    desktop.postPointer(
      t,
      { action: "click", wechatSearch: true },
      { x: bx, y: by },
    );
  }
  await delay(250);
  p.check();
  const result = await query("$handle=[long]" + h + ";" + search, p.signal);
  p.check();
  if (/^-?\d+\s+-?\d+$/.test(result)) {
    const [x, y] = result.split(/\s+/).map(Number);
    const now = desktop.identify(h);
    if (
      now.h !== h ||
      now.pid !== t.pid ||
      now.x !== t.x ||
      now.y !== t.y ||
      now.w !== t.w ||
      now.height !== t.height
    )
      throw Error("微信窗口已变化");
    if (!takeMouse)
      desktop.postPointer(
        now,
        { action: "click", verifiedWechatPopup: true },
        { x, y },
      );
    else
      desktop.apply(
        now,
        {
          action: "click",
          ownedPopup: true,
          x: Math.round((1000 * (x - t.x)) / t.w),
          y: Math.round((1000 * (y - t.y)) / t.height),
        },
        true,
      );
    await delay(500);
    p.check();
    const status = await query(
      "$handle=[long]" +
        h +
        ";" +
        ui.split("$box=")[0] +
        `
 $edit=find $a::AutomationIdProperty 'chat_input_field'
 if($edit -and $edit.Current.Name -eq $name){'ok'}
 `,
      p.signal,
    );
    if (status !== "ok") throw Error("未核实助手会话");
    return;
  }
  if (result !== "ok")
    throw Error(
      {
        focus: "微信搜索框未聚焦",
        busy: "请先清空微信搜索框",
        unverified: "已选择助手，未核实会话",
        missing: "未找到微信内置文件传输助手",
      }[result] || "请核对微信窗口",
    );
}
module.exports = { wechat };
