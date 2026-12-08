# 开发维护入口

本页供维护者和协作AI使用；产品说明见[README](../../README.md)，当前证据见[PROJECT_STATUS](PROJECT_STATUS.md)，下一项见[PRODUCT_ROADMAP](PRODUCT_ROADMAP.md)。先执行 `git status --short --branch`、`git log -3 --oneline`，确认修改归属。项目约定见[AGENTS](../../AGENTS.md)。

## 独立准备与校验

根开发入口需要Node22.16+、pnpm12.6.0；完整P1值候选检查另需Python3.9+标准库和IANA时区资料。存储检查含子进程SIGKILL，当前使用Linux／WSL等POSIX宿主，原生Windows不静默跳过。此为宿主工具前提，不改变Android最低版本／WebView政策。仓库根目录执行：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check:contracts
pnpm check:ledger
pnpm check:p1-review
pnpm check:p1-values
pnpm check:p1-json
pnpm check:p1-patch
pnpm check:p1-boundary
pnpm check:p1-families
pnpm check:p1-zones
pnpm check:p1-store
pnpm check:p1-history
pnpm check:p1-desktop-source
pnpm check:p1-canonical
pnpm typecheck
node scripts/prepare-android-probe.mjs --output /tmp/travelflow-mobile-probe
```

生成目录必须不存在，脚本拒绝覆盖。Windows可使用自己的新目录路径；构建不读取电脑仓库或Python业务，也不拉取其main。首次安装依赖仍需网络，只有显式更新契约才需上游Git副本。生成器在目标目录按独立锁文件安装Capacitor候选，不安装SDK或接受许可。

Android构建需JDK21、SDK Platform36、Build Tools35.0.0；Gradle wrapper8.14.3、AGP8.13.0。为当前进程设置自己的JAVA_HOME／ANDROID_HOME／ANDROID_USER_HOME／GRADLE_USER_HOME，在生成工程android目录运行 `./gradlew :app:assembleDebug --no-daemon`，Windows用gradlew.bat。debug APK在 `app/build/outputs/apk/debug/app-debug.apk`。本机已授权用于隔离原型的SDK许可与下载，缓存沿用 `~/.cache/travelflow-p0-android/`；其他贡献者自行安装并接受许可。CI只构建候选APK，不发布或签署正式安装包。

## 本机隔离环境与模拟器接续

这些是已有WSL开发环境的可选缓存，先确认存在，不作为其他贡献者的安装前提：SDK在`~/.cache/travelflow-p0-android/sdk`，JDK21在同缓存的`jdk21/jdk-21.0.13+9`，Gradle缓存为`gradle`，Android用户配置为`android-user`，AVD为`avd`。不要复制个人配置、修改全局环境或清理其他设备。

已有隔离AVD名`travelflow_p0_api35`，系统镜像API35/default/x86_64；其历史WebView为124。可先运行：

```sh
export ANDROID_HOME="$HOME/.cache/travelflow-p0-android/sdk"
export ANDROID_USER_HOME="$HOME/.cache/travelflow-p0-android/android-user"
export ANDROID_AVD_HOME="$HOME/.cache/travelflow-p0-android/avd"
"$ANDROID_HOME/emulator/emulator" -accel-check
"$ANDROID_HOME/emulator/emulator" -list-avds
"$ANDROID_HOME/platform-tools/adb" devices
```

确认5580端口未被其他模拟器占用、上述AVD存在后，可另开开发终端运行 `"$ANDROID_HOME/emulator/emulator" -avd travelflow_p0_api35 -port 5580 -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader -memory 1536 -cores 2`。若已有自己的实例则复用，不能默认重置或清数据；缺少AVD时按[Android官方AVD工具说明](https://developer.android.com/tools/avdmanager)创建自己的隔离镜像。先确认启动完成，再向明确的`emulator-5580`安装生成工程中的debug APK。本节API35的ADB命令指定`-s emulator-5580`，其他隔离组合见兼容性一节；不能使用默认第一台设备。验收后仅关闭自己启动的实例、回显服务和端口转发。

应用启动命令为 `adb -s emulator-5580 shell am start -n org.travelflow.p0/.MainActivity`，强停用 `adb -s emulator-5580 shell am force-stop org.travelflow.p0`；这里adb指上面SDK的platform-tools/adb，未加入PATH时使用完整路径。默认安装APK、切换网络、强停都仅限隔离模拟器；指定USB手机的明确授权例外见后文，切网仍不在真机授权内。SDK／生成工程路径可能在机器清理后消失，应按文档重新准备，不能把旧/tmp路径存在当作验收前提。

页面调试：debug WebView支持页面CDP，先用ADB的`pidof org.travelflow.p0`取得当前PID，再转发该PID对应的`localabstract:webview_devtools_remote_<PID>`到自己选择的本机端口。重启应用后PID会变，需重新转发。历史Playwright CLI／connectOverCDP因WebView不支持桌面浏览器上下文管理失败，实际触摸验证使用页面CDP的`Input.dispatchTouchEvent`；不要把桌面浏览器测试替代原生插件验证。

## 原型交互验收

可选测试对端：`python scripts/android_probe_service.py`，仅监听127.0.0.1:18510，不读取.env，Python仅用于开发测试。只向自己的隔离模拟器安装org.travelflow.p0；打开后原生桥就绪，保存1.23元，重放同一操作条数／金额不增加；强停重开保持，关闭网络后冷启动可继续新增。恢复网络时测试POST通过；停止测试服务后网络失败，但本地继续保存。已有记录不会因重开归零，不能默认每次验收从空库开始。

服务无CORS；原生HTTP访问10.0.2.2的宿主回显服务，虚构token非真实鉴权。仅debug为该地址允许明文，release默认拒绝；此地址不适用真机。未调用真实模型／地图，流式／取消实验见下一节。浏览器无法提供原生插件能力；不可把桌面触屏模拟当Android验收。

## 原生流式／取消验收

生成器包含`ProbeStreamPlugin.java`：使用Android自带的`HttpURLConnection`和UTF-8读取器，在独立工作线程读取受控SSE；另一个线程执行`disconnect()`，避免桥线程被取消操作阻塞。探针只接受固定模式、传输类型和虚构请求ID，只访问`10.0.2.2:18510–18515`，不接收任意URL、真实凭据或业务数据，不增加运行时依赖，也不替代原有SQLite／普通HTTP实验。默认选HTTP；下节说明可选HTTPS服务。

准备新工程、构建并向明确的隔离模拟器安装后，运行上面的`python scripts/android_probe_service.py`。页面依次操作「分块输出」「读取超时」「中途断开」「从上次分块恢复」；另开一次「读取超时」，在首块出现后点「取消原生请求」。预期：中文逐块显示；停顿约1.5秒触发`TIMEOUT`；截断响应是失败；显式恢复只显示第2、3块；取消终态后不再追加分块，本地保存按钮始终可用。恢复编号只在当前页面内存中保留，重启后的续传、真实供应商恢复语义尚未定义。测试服务通过分块编码故意切开中文UTF-8字节，末尾使用实验性`[DONE]`标记；当前解析器不代表通用SSE／供应商适配器。

可复现自动验收使用Node22+内置WebSocket，通过页面CDP真实触摸按钮并检查原生事件；不用桌面浏览器代替Android。确认选定本机端口未占用，按当前PID执行转发（将`<PID>`和`<PORT>`替换为实际值）：

```sh
"$ANDROID_HOME/platform-tools/adb" -s emulator-5580 shell pidof org.travelflow.p0
"$ANDROID_HOME/platform-tools/adb" -s emulator-5580 forward tcp:<PORT> localabstract:webview_devtools_remote_<PID>
node scripts/check-android-stream.mjs --port <PORT>
```

脚本要求页面选择HTTP、测试服务运行，输出`passed: true`及分块、取消、服务端断连和恢复时序。它会向虚构数据库追加一条123分并重放同ID，既有记录保留；不要要求初始金额为零。它同时验证正常完成、内置HTTP整包返回对照、阻塞读取消、立即取消、并发请求拒绝、错误ID取消拒绝、读取超时、截断后按`Last-Event-ID`重连、HTTP503及本地记录不受影响。取消必须在1秒内返回原生终态，且服务端在读取超时前观察到`peer_closed`，只忽略JS回调不算通过。连接阶段与总时限使用下节的专门验收，不能由本脚本推断。

断网冷启动验收：仅对明确的`emulator-5580`执行`adb -s emulator-5580 shell cmd connectivity airplane-mode enable`，强停后重启应用，更新PID与端口转发，再运行`node scripts/check-android-stream.mjs --port <PORT> --offline`。预期网络请求报错，原有余额保留、新增123分且重放不增加。恢复飞行模式原状态后，单独停止自己的测试服务，再运行同一`--offline`命令验证服务不可用；此参数只断言请求失败及本地写入可用，不替操作者证明或切换飞行模式。最后恢复服务和网络，强停重开核对金额并再次「分块输出」。不得清库。结束后移除自己的`adb -s emulator-5580 forward --remove tcp:<PORT>`，停止自己的服务与模拟器。

## HTTPS、虚构凭据与连接阶段验收

额外开发工具为OpenSSL和Python3.9+标准库。以下目录均需是仓库外的新目录，生成器拒绝覆盖；证书有效期2天，过期后重新生成一套，不能关闭证书验证。只向自己的隔离模拟器安装debug APK，不向Android系统或宿主安装CA：

```sh
python scripts/prepare-probe-tls.py --output /tmp/travelflow-probe-tls
node scripts/prepare-android-probe.mjs --output /tmp/travelflow-probe-tls-app --tls-fixtures /tmp/travelflow-probe-tls
python scripts/android_probe_service.py --tls-fixtures /tmp/travelflow-probe-tls
```

按上文构建、安装和转发当前WebView后，运行`node scripts/check-android-tls.mjs --port <PORT>`，预期`passed: true`。本脚本会生成／移除／重建专用虚构凭据，向虚构账本追加123分并重放一次，不清库。选择器由脚本设值，按钮通过页面CDP真实触摸。手工入口为「准备虚构凭据」、选择HTTPS类型、再操作分块、缺少／错误虚构凭据、拒绝重定向、TLS握手停顿及取消、持续分块与总时限。

端口18510为HTTP与只读观测，18511为有效HTTPS，18512为不受信任证书，18513为主机名不匹配，18514为过期证书，18515接收TLS ClientHello但不回复。预期：有效HTTPS返回中文分块；三类错误证书返回`TLS_FAILED`且没有HTTP请求；缺少／错误授权返回HTTP401；重定向返回HTTP307且目标未收到请求。TLS握手停顿应约1500毫秒返回`CONNECT_TIMEOUT`，握手期间取消应在1秒内出现原生终态且服务端观察到关闭。此实验已完成TCP连接，不能冒充TCP SYN黑洞或DNS阶段验证。

`drip`模式每约500毫秒输出一块，单次读取不会触发1500毫秒读取超时，但2500毫秒总时限应产生`DEADLINE`并关闭连接。其他模式总时限固定6000毫秒。这些值都是测试阈值，尚非产品策略；异常事件区分连接／读取阶段与HTTP状态，不返回底层包含请求信息的异常消息。

`ProbeCredentials.java`只允许公开的固定虚构值：AES密钥由AndroidKeyStore管理，AES-GCM密文与IV位于应用私有`shared_prefs/p0-synthetic-credential.xml`，不写账本、不通过JS桥返回、不参与同步；「移除」仅处理该专用文件内容与`travelflow_p0_synthetic_v1`别名。强停重开、更新PID／转发后运行`node scripts/check-android-tls.mjs --port <PORT> --cold-start`，脚本不会重新准备凭据，预期仍能完成HTTPS。点击「移除虚构凭据」后可运行`--expect-credential-failure`，预期`CREDENTIAL_UNAVAILABLE`且账本不变；完成后显式重新准备虚构凭据。

损坏密文的开发复现仅限该隔离模拟器：先强停，用`adb -s emulator-5580 exec-out run-as org.travelflow.p0 cat shared_prefs/p0-synthetic-credential.xml`保存仓库外备份；在副本中Base64解码`ciphertext`、翻转一个字节再编码，保留原IV及有效XML。用`adb -s emulator-5580 push`暂存到专用`/data/local/tmp/travelflow-p0-credential-fixture.xml`，再以`adb -s emulator-5580 shell run-as org.travelflow.p0 cp`复制到上述专用prefs文件。重启／更新转发后运行`--expect-credential-failure`，应明确失败且不删除密文或账本。最后强停、按同样方式还原备份、删除暂存文件，再冷启动验收。不要直接修改SQLite或其他prefs；不能将该虚构文件操作套到用户凭据。

不带`--tls-fixtures`生成的debug默认只信任系统CA；向隔离模拟器替换安装该APK后运行`--expect-untrusted`，预期连有效测试证书也被拒绝。带测试CA的工程只在debug的`10.0.2.2`域配置引用它；main／release只信任系统CA并拒绝明文。可构建`:app:assembleDebug :app:assembleRelease`（release不签名、不安装、不发布），再检查实际打包资源：

```sh
python scripts/check-probe-apk.py --aapt2 "$ANDROID_HOME/build-tools/35.0.0/aapt2" --debug <DEBUG_APK> --release <UNSIGNED_RELEASE_APK> --tls-fixtures /tmp/travelflow-probe-tls
```

预期debug仅含一个测试CA，release无测试CA、无明文例外、无备份权限，双方无私钥。CI执行该打包检查，不运行模拟器。TLS私钥和证书目录必须留在仓库外；生成器只复制经摘要核对的单个公开CA到debug，篡改摘要会被拒绝。资料依据见[Android网络配置](https://developer.android.com/privacy-and-security/security-config)及[AndroidKeyStore](https://developer.android.com/privacy-and-security/keystore)。虚构值本身公开且编译进实验，模拟器未证明硬件密钥背书、真实凭据生命周期、卸载恢复或正式安全方案。

## 兼容性诊断与隔离系统对照

评审依据与待确认范围见[Android框架评审](ANDROID_FRAMEWORK_REVIEW.md)。当前页面先运行经典`bootstrap.js`，按本构建需要检查ES模块、安全上下文、随机操作ID、CSS变量与层叠层；缺少能力时显示更新提示、保持按钮禁用，不加载业务实验模块，也不把未读取的账目显示为零。模块加载／解析失败另有错误提示。这不是正式最低版本政策，也没有改写vendor设计快照；正式降级／转译方案仍待验证。

连接已明确转发的隔离WebView后运行`node scripts/check-android-compat.mjs --port <PORT>`。输出`scope: current_webview_only`、实际UA、功能检测与布局宽度；不支持当前构建时仍先输出JSON，再以非零退出。`platform`仅是浏览器报告，不是实际CPU／进程位数证明。源码检查、UA伪装或桌面浏览器不能代替系统对照。诊断只读页面，不写入记录；功能通过后仍需运行HTTP／TLS及离线冷启动验收。

本机新增的隔离AVD为`travelflow_p0_api30`，官方包`system-images;android-30;default;x86_64` revision11。先确认5582与自己的CDP端口未被占用，AVD确属本任务；仅启动该实例，所有相关ADB明确使用`-s emulator-5582`。需要重新准备时，沿用前述独立缓存环境，目标AVD／目录必须不存在，不加`--force`：

```sh
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "system-images;android-30;default;x86_64"
printf 'no\n' | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd --name travelflow_p0_api30 --package "system-images;android-30;default;x86_64" --device pixel_2 --path "$ANDROID_AVD_HOME/travelflow_p0_api30.avd"
"$ANDROID_HOME/emulator/emulator" -avd travelflow_p0_api30 -port 5582 -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader -memory 1536 -cores 2 -skin 320x640
```

AVD工具本机曾报告缺少镜像`devices.xml`但创建成功；必须核对实际config／启动后的SDK及提供方，不只依赖退出码。API35仍保留在5580，两者不能混用。安装前确认`adb -s emulator-5582 shell getprop ro.build.version.sdk`为30、启动完成，再安装自己生成的debug APK。使用当前PID转发到自己的独立CDP端口（本轮API30为19236、API35为19235），命令与前文相同但显式替换设备序列号；重启后重新获取PID。

镜像自带WebView83可作不支持分支验证：预期诊断缺少`randomUUID`／`cssLayers`，页面明确提示更新、所有按钮禁用且没有加载`probe.js`，原有虚构SQLite不被改写。仅在自己的隔离模拟器中，可用`adb -s emulator-5582 shell cmd package uninstall-system-updates com.android.webview`撤销自己安装的WebView测试更新以重现；不得清除P0应用数据，也不得对真机执行。此命令本机回显Success但退出码为1，应以`dumpsys webviewupdate`中的实际提供方版本确认，不把退出码冒充成功或失败证据。

可用测试更新来源是已有官方API35/default/x86_64镜像中的`/product/app/webview/webview.apk`，本机副本在`~/.cache/travelflow-p0-android/webview124-api35-fixture.apk`。仅从明确的`emulator-5580`用`adb pull`提取到仓库外，以`aapt2 dump badging`核对包`com.android.webview`、版本124.0.6367.219、minSdk26及匹配ABI；先核对目标系统的提供方列表允许这个包，再对明确的`emulator-5582`执行`adb install -r <WEBVIEW_FIXTURE_APK>`。不重签、不改系统白名单、不向宿主安装CA，不将测试内核分发或推荐给真实用户。

更新后强停／启动P0、更新PID与转发，运行诊断、`check-android-tls.mjs`和`check-android-stream.mjs`。再按前文离线步骤显式改用`emulator-5582`及其CDP端口；网络恢复后`--cold-start`不重新准备凭据，预期HTTPS完成，新增与重放记录保持。诊断的layout／visual宽度都记录，窄视口控件应无横向溢出；这不是正式手机交互验收。触摸脚本等待滚动绘制并将布局坐标换算为`visualViewport`坐标，不以JS `.click()`替代原生触摸。

API26/default/x86_64 revision1的本机AVD`travelflow_p0_api26`仅是失败调查缓存，不是可用验收基线：系统允许的提供方为Chrome／Google包，自带与安装的`com.android.webview`不在列表；`dumpsys webviewupdate`无当前提供方，P0在WebView创建前报`MissingWebViewPackageException`。安装包minSdk匹配也不能绕过系统提供方策略。未修改该系统白名单；API24／26已补Google镜像的Chrome69启动保护及后述Chrome119的32／64位匹配路径，不据此宣布应用不支持Android7／8。结束后仅关闭自己的实例、服务和端口转发，保留既有记录。

### API33官方提供方组合复现

已有专用AVD `travelflow_p0_provider_source33` 来自官方 `system-images;android-33;google_apis;x86_64` revision17，之前仅用于组件核验；本轮也用于原型运行。沿用本页隔离缓存变量，在确认5558未占用后，启动命令中的AVD改为该名称、端口改为5558；不得清数据或覆盖AVD。先用下节只读工具确认SDK33、启动完成及实际提供方 `com.google.android.webview` 109.0.5414.123，不需要另外安装引擎。

重新生成新TLS证书与原型目录、构建debug，安装到明确的 `emulator-5558`；取当前PID并转发到自己的空闲端口（本轮19238）。依次运行 `check-android-compat.mjs`、`check-android-tls.mjs`、`check-android-stream.mjs`，参数均为 `--port 19238`。按前文断网冷启动步骤操作时，明确替换为该序列号，并每次更新PID／转发；先记录飞行模式原值，结束后恢复。恢复网络后强停重开，运行 `check-android-tls.mjs --port 19238 --cold-start`，确认不重新准备凭据仍可HTTPS，账目不增加。各脚本预期结果与副作用同前文，初始库不要求为空；准确结果见PROJECT_STATUS。

这组同时改变OS与WebView，是组合验收，不是固定引擎的单变量OS对照。`colorMix=false`只记录当前悬停阴影增强缺失，不改vendor快照，也不当作正式交互验收。

### 提供方与候选APK的只读核验

先通过启动命令／AVD配置确认实例确属自己的隔离环境，再运行（序列号仅作示例，不能固定复用）：

```sh
python3 scripts/inspect-android-provider.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5558 --expect-sdk 26
python3 scripts/inspect-webview-apk.py --apk /path/to/candidate.apk --aapt2 "$ANDROID_HOME/build-tools/35.0.0/aapt2" --apksigner "$ANDROID_HOME/build-tools/35.0.0/apksigner" --sdk 26
```

提供方工具拒绝非`emulator-N`序列号、非模拟器属性或SDK不符；退出0表示已观察到提供方，1表示明确未就绪，2表示此接口无法判定。API24的空dumpsys应为未知；`configuredProvider`只是配置值，不替代实际状态。`providerSelected=true`也不能代替页面、存储或网络验收。

APK工具需要可运行的JDK及Android Build Tools，执行实际签名校验；输出`minimumSdkMet`只比较最低系统要求，不能当作总体兼容结论。还须核对目标提供方白名单、已有包签名身份／更新资格、ABI、静态库与实际运行。签名有效不等于发布者身份可信，应与可靠来源的预期证书另行比对。工具不安装APK、不获取第三方组件、不调整设备。Google旧系统与官方109候选的实际结果见PROJECT_STATUS新增章节；本机缓存不是其他贡献者必需条件。

已获用户授权，可从第三方镜像站取得原版组件，核验通过后仅用于本项目隔离模拟器。参考APK必须独立取自可信官方镜像，不能用同一镜像站的另一份下载自证身份。API26 Google镜像的 `/system/app/Chrome/Chrome.apk` 已提取到仓库外缓存 `google-chrome69-source26.apk`；实际文件SHA256为 `a1495bdd1c7774a16fc7c41f0dfbec81c2fb7402a35d543c28635cda32dd6b61`，签名证书SHA256为 `f0fd6c5b410f25cb25c3b53346c8972fae30f8ee7411df910480ad6b2d60db83`。复现应从自己明确的同类官方AVD提取，并记录来源，不把网站展示的摘要当作已下载文件的核验。

可选的候选准入检查（参数三项须一起提供）：

```sh
python3 scripts/inspect-webview-apk.py --apk /path/to/candidate.apk --aapt2 "$ANDROID_HOME/build-tools/35.0.0/aapt2" --apksigner "$ANDROID_HOME/build-tools/35.0.0/apksigner" --sdk 26 --reference-apk /path/to/official-chrome.apk --expect-package com.android.chrome --require-abi x86_64
```

`candidateCheck.passed`与退出0仅表示包名、同包签名集合、SDK上下界、指定ABI、WebView库声明及没有未解决静态库依赖都满足本工具条件；拒绝时输出逐项布尔值并退出1。签名集合严格相同，不自动接受密钥轮换。纯元数据模式不变，仍可报告不匹配条件供调查。此工具不检查系统白名单、更新版本码资格、完整split集合、引擎功能或真正运行；即使69样本元数据通过，当前原型仍缺少页面能力。带静态库的候选保守拒绝，不为其自动下载／安装依赖。下载的HTML／错误页或签名无效的APK直接失败，不会得到准入结果。

此前APKMirror／APKPure／Softpedia下载访问返回403，正常浏览器同样受阻；Uptodown的已检查119及其他候选页面仅提供ARM变体，没有取得可用于现有x86隔离AVD的候选。不要把页面架构描述写成已核验APK，也不要修改包名／重签／系统白名单来绕过。没有需要用户再次确认的来源权限；后续已取得匹配的x86原版文件并运行，见下一小节。

### API24／26的32位Chrome119组合复现

已核验的历史测试组件来自[候选页面](https://apk.gold/download?file_id=2753516/chrome)的正常下载入口，本机仓库外副本为 `~/.cache/travelflow-p0-android/google-chrome119-193-x86-fixture.apk`。实际文件191313115字节，SHA256 `d88b3e77e8aa6c98d07bdad4099caf22d36a495312116549e1fde1aad6ad2f14`；版本119.0.6045.193／code604519326，minSdk24／maxSdk28，仅x86，签名证书与上述官方Chrome69基准一致。站点URL不是真实性证明，下载文件仍须先执行准入检查；页面及下载地址可能变化，摘要不同的文件不得沿用本次结论。不提交或向用户分发APK，不将历史引擎推荐给真实设备。

关键前提是**应用进程与引擎ABI匹配**。不能因为 `ro.product.cpu.abilist` 同时列x86_64／x86就选32位组件：实际64位P0加载这份库已失败。确认应用运行的位数可执行 `adb -s <明确序列号> shell run-as org.travelflow.p0 readlink /proc/<当前PID>/exe`，本轮32位组合应为 `/system/bin/app_process32`；`navigator.platform`不能替代此证据。64位进程的准入应指定 `--require-abi x86_64`，会拒绝此文件，不能为“通过”而更改要求。

本机新建官方包与专用AVD：

| SDK包 | revision | AVD | 本轮端口 |
| --- | --- | --- | --- |
| `system-images;android-24;google_apis;x86` | 27 | `travelflow_p0_api24_google_x86` | 5560 |
| `system-images;android-26;google_apis;x86` | 16 | `travelflow_p0_api26_google_x86` | 5558 |

沿用本页SDK缓存环境，用sdkmanager安装表中包，缺少AVD时按前述avdmanager流程创建独立名称／新目录，不加force；现有AVD复用、不清数据。启动前确认端口空闲及config指向表中包，启动后核对SDK、启动完成、系统ABI仅x86。对候选分别运行上节准入命令，`--sdk`改为24／26、`--require-abi x86`；参考APK必须保留官方来源。通过后才向明确设备执行 `adb -s <序列号> install -r <候选APK>`，再安装自己独立构建且测试CA仍有效的debug原型。API26的dumpsys应选中Chrome119；API24空dumpsys仍报告未知，不把配置值替代实际运行。

启动P0、取得PID／核对进程为32位、转发CDP。依次执行能力、TLS、HTTP脚本（API26本轮19238，API24本轮19239）；预期页面实际Chrome119、原生桥就绪及三脚本通过，初始金额不限，已有虚构记录保留。新AVD本轮各从0到123、246分，不要求后续重新从零开始。

API24／26的 `cmd connectivity` 没有shell实现，且可能退出0；不能仅看退出码判断切网。直接发送飞行模式广播被系统拒绝，本轮未用root绕过。断网验收改用系统设置UI：先记录 `settings get global airplane_mode_on` 原值，执行 `adb -s <序列号> shell am start -a android.settings.AIRPLANE_MODE_SETTINGS`；用 `uiautomator dump` 检查当前“Airplane mode”行和开关真实状态，再通过该明确设备的 `input tap` 触摸实际坐标，等待设置值变为1。不可复用其他系统的坐标，也不可仅写global设置值冒充网络已关闭。

确认状态1后强停冷启动P0，更新PID／转发，运行 `check-android-stream.mjs --port <端口> --offline`；应网络失败、余额保留、新增123分且重放不增加。再从同一系统设置UI恢复原值（本轮为0），确认后强停冷启动、更新PID／转发，运行 `check-android-tls.mjs --port <端口> --cold-start`，应不重新准备凭据就成功HTTPS，记录数／金额前后一致。本轮各最终3条／369分。设置值、网络失败与冷启动后的行为分别核对，不把服务停止当真实断网。结束后移除自己创建的uiautomator暂存文件、转发、测试服务及实例；保留AVD数据。更多结果与未验边界见PROJECT_STATUS。

### API24／26的64位Chrome119组合复现

2026-11-12沿用官方Google APIs/x86_64专用AVD：`travelflow_p0_api24_google`为revision27，`travelflow_p0_api26_google`为revision16。本轮分别5560／19239、5558／19238；先确认端口空闲与实例归属，再按前文启动，不清库、不覆盖AVD。这是64位组合，对应32位实例及数据继续保留。

组件来自[Downzen119候选页](https://downzen.com/en/android/chrome-browser-google/download/11906045193/)的x86_64正常下载入口，仓库外缓存为`~/.cache/travelflow-p0-android/google-chrome119-193-x64-fixture.apks`及`chrome119-193-x64-splits/`。APKS只是ZIP容器，不安装网站推荐的额外安装器；先检查下载完整性与路径，再只提取其中8个APK到新目录，不执行容器内容。容器／主包摘要、精确分包集合及来源结果见PROJECT_STATUS，短期签名下载URL不写入仓库。下载HTML、403响应或未完成文件不能继续安装。

主包沿前述准入命令检查，指定`--require-abi x86_64`，API24／26分别核对SDK；该主包versionCode604519327、minSdk24／maxSdk28，含两种ABI且没有Trichrome静态库依赖。必须另对8个APK逐个执行`apksigner verify --print-certs`，只比较`Signer #... certificate SHA-256 digest`（不要误把Source Stamp证书当应用签名）；均须与官方Chrome69同包签名一致。用aapt2核对相同包名／versionCode及唯一split名称，检查ZIP完整性，保留原始签名。不因主包准入通过便假定其他分包有效／齐全，也不从其他版本混入分包。

核验完成后，在已确认的目标实例运行（目录只含本次8份已核验文件）：

```sh
"$ANDROID_HOME/platform-tools/adb" -s <明确序列号> install-multiple -r /path/to/verified-splits/*.apk
"$ANDROID_HOME/platform-tools/adb" -s <同一序列号> shell pm path com.android.chrome
```

API26本轮安装成功并选中119。API24的ADB提交返回异常，但系统PackageManager日志显示已完成，pm path包含base和七个split，随后完整原型路径通过；不能只凭命令异常反复重装，也不能只凭包列表算运行通过。API24的提供方dumpsys仍为空，工具报告未知，实际加载由页面和原生进程另证。用`run-as org.travelflow.p0 readlink /proc/<当前PID>/exe`确认app_process64，结合内核／提供方库；API26的navigator.platform显示i686也不能代替此检查。

本轮11月9日测试证书已过期，须生成新的两天TLS材料和独立emulator工程，按前文构建debug／unsigned release、完整lint及实际打包检查；本轮生成目录为`/tmp/travelflow-p0-{tls,app}-20261112-x64`，临时目录不是接续前提。安装新的原型debug后，按当前PID转发CDP，依次运行能力、完整TLS、完整HTTP脚本。再沿32位小节的设置UI流程真实切换飞行模式、强停冷启动及`--offline`；不要套用坐标，API24与26的设置布局不同，触摸后要等实际状态并核对。恢复原值后再强停冷启动，TLS `--cold-start`必须不重新准备凭据而成功、本地不增记录。

两组本轮各从0到TLS后123、HTTP后246、断网新增／重放后369分，冷读前后3条／369分保持；再次复验须从已有记录计算，不能清库凑期望值。可用`check-android-local.mjs --port <端口> --expect-local 3 369`复核本轮持久结果；该只读断言不发网络请求。结束后确认飞行模式恢复原值、移除自己的UI暂存文件和转发、停止自己的服务与实例，保留数据。不要把历史Chrome119安装到用户手机，或把两个模拟器结果当所有旧ARM设备已支持。

### 本地触摸与强停恢复验收

新增入口只连接操作者已经明确转发的P0 WebView，不发现／选择ADB设备，不安装APK，不改变网络：

```sh
node scripts/check-android-local.mjs --port <CDP端口>
node scripts/check-android-local.mjs --port <CDP端口> --expect-local <记录数> <整数分>
```

第一条会真实触摸保存和同ID重放：原记录逐条保持，只追加一条123分，重放整个原生快照不变；输出前后计数／金额，不输出记录ID。随后仅强停、重开自己的P0应用，更新PID与转发，再用第二条只读核对预期持久结果。原库不要求为空，禁止为固定预期清数据。当前脚本仅验证固定虚构表，不是正式消费、日期、迁移或同步验收。

共享CDP驱动在发送touchend后等待目标按钮的可信click事件，错目标或3秒内未收到点击均失败，并清除临时监听器／回执。API36首次执行时观测到约300毫秒的click延迟，旧脚本曾读到旧终态并提前滚动；等待真实事件后完整TLS／HTTP通过。不得用JS `.click()`、任意补眠或降低取消／超时要求制造通过。

### API36官方模拟器复现

官方包 `system-images;android-36;google_apis;x86_64` revision7，本机专用AVD `travelflow_p0_api36_google`。按前文SDK／AVD流程准备或复用，不覆盖、不清数据；本轮空闲端口5558、CDP19238。实际Google WebView133.0.6943.137，`app_process64`、内核和提供方为x86_64；ABI列表中的arm64-v8a不代表ARM64真机证据。独立原型的targetSdk为36，本轮复用此前已构建且测试CA仍有效的APK；过期后须按前文重新准备。

确认归属、SDK36、启动完成及当前提供方后，安装自建debug、取PID并转发，依次运行能力／TLS／HTTP完整脚本。确认飞行模式原值后，用实际支持的 `cmd connectivity airplane-mode enable` 切换并核对状态为1；强停冷启动、更新PID／转发，再运行HTTP脚本 `--offline`。恢复原值0，强停冷启动、更新转发，TLS脚本 `--cold-start` 应读取已有虚构凭据成功。最后可跑上述本地触摸与只读强停检查；本轮最终4条／492分。具体覆盖与安全区早期日志边界见PROJECT_STATUS，不把此组合当全部Android16设备或正式交互验收。

### 用户指定USB真机的授权与本地验收

AGENTS默认仅限隔离模拟器。用户最初批准已识别ELI-AN00手机的安装／本地记录／重放／本包强停恢复；审阅USB候选包与范围后，又明确允许继续该给定USB手机的测试，已完成本包更新、USB回环虚构HTTP／TLS及公开虚构凭据验收。授权不扩展到其他设备、其他用户空间、真实供应商／密钥、飞行模式、WebView更新或其他应用数据。新会话先只读识别并核对已有授权，不能把型号当唯一设备标识，也不把设备序列号写入Git。若没有对应授权，仍按模拟器边界执行；不要把本次例外改成全局真机权限。

本轮通过Windows既有ADB服务发现已授权设备，复用该服务对应的adb.exe与服务端口（不使用别的版本触发服务重启），未改全局ADB。先记录 `am get-current-user`，包查询用 `pm list packages --user <用户ID> org.travelflow.p0`，首次安装应显式指定该用户并拒绝覆盖来源未知的已有包；已核对为本实验包的授权更新用`install -r --user <用户ID> <APK>`，先核对签名与保存原生账本摘要，更新后确认原记录／金额不变；启动／强停同样显式 `--user <用户ID>`。OEM受保护空间的访问错误不能通过root／遍历绕过，也不能把命令退出0当查询可靠。

只安装已审阅的独立debug APK；首轮本地包SHA256 `f27e4d10632a705bde56353f1c5f1496ad505a6b200ea7150ea3afd5faaba0ae`，仅INTERNET及本包内部动态接收器权限，应用ID `org.travelflow.p0`，不是正式签名发布。重新生成／构建会改变摘要，应重新核对来源和打包策略，不能照搬本值。该首轮包联网入口固定10.0.2.2，仅用于模拟器；后续真机网络验收须使用下节USB配置包，不对旧包运行新版HTTP脚本。

应用启动后，取本包当前PID，以 `run-as org.travelflow.p0 --user <用户ID> readlink /proc/<PID>/exe` 核对位数，结合 `uname -m` 和系统ABI；本轮手机为aarch64／app_process64。为该明确序列号创建自己的CDP转发，首次用 `forward --no-rebind tcp:<端口> localabstract:webview_devtools_remote_<PID>` 防止覆盖既有端口。Windows ADB的转发位于Windows localhost，本轮用Windows Node22+运行同一仓库脚本（必要时使用WSL仓库的UNC路径），不将其误当WSL localhost；无需重启用户ADB或映射手机存储。

先跑能力诊断，再跑本地触摸脚本。只强停／启动该用户下本包，更新PID／自己的转发，用 `--expect-local` 只读验证。首轮手机1条／123分；后续USB验收至4条／492分，具体网络与凭据覆盖见下节和PROJECT_STATUS。验收后移除本轮转发、结束本包调试，保留应用与虚构记录，不卸载／清数据。不得将已有范围扩大为其他设备或真实业务测试。

### USB回环配置的生成、审查与验收

当前生成器仅接受 `--target emulator|usb`：默认emulator为10.0.2.2，usb为127.0.0.1；没有任意地址参数。两种工程都生成ProbeEndpoint.java及probe-endpoint.js，原生流式和普通HTTP测试共享固定目标。新版HTTP验收脚本需要这些资产，应匹配新生成APK；不要直接套到旧安装包。证书fixture的host须匹配target，旧v1无host字段仅视为emulator；混用在创建工程／启动服务前拒绝。

准备仓库外的新目录（不覆盖），USB示例：

```sh
python3 scripts/prepare-probe-tls.py --output /tmp/travelflow-usb-tls --target usb
node scripts/prepare-android-probe.mjs --output /tmp/travelflow-usb-app --tls-fixtures /tmp/travelflow-usb-tls --target usb
python3 scripts/android_probe_service.py --tls-fixtures /tmp/travelflow-usb-tls --target usb
```

emulator配置同样可显式传 `--target emulator`，或沿用默认命令。证书只含对应测试IP，host不匹配／不信任／过期端口保持独立；服务307目标也采用同一固定IP。服务始终仅监听宿主127.0.0.1的18510–18515，不读取.env。测试CA仅进debug的唯一对应域，release只信任系统CA并拒绝明文；不向手机或宿主系统安装CA。生成后按前文构建debug／unsigned release及完整debug lint，再给 `check-probe-apk.py` 增加同一 `--target usb`。该检查解析实际打包XML层级及资产：不能只凭某个字符串存在就判断CA范围，测试CA若移到base-config全域信任也须拒绝。

**反向转发必须明确回环绑定。** 本轮API36实测，标准 `adb reverse tcp:PORT tcp:PORT` 监听通配地址；地址参数又被客户端校验拒绝。新增工具通过已有ADB本机服务请求标准协议的localhost监听，依据[AOSP socket_spec_listen](https://android.googlesource.com/platform/packages/modules/adb/+/30e74acef93318b07a2de7ffca5086dde868ad01/socket_spec.cpp)。不修改ADB、不绕过设备授权、不启动或重启服务；先确认设备归属、授权和已有服务端口，再执行：

```sh
node scripts/check-probe-reverse.mjs
node scripts/manage-probe-reverse.mjs --server-port <已有ADB端口> --serial <明确序列号> --action add
node scripts/manage-probe-reverse.mjs --server-port <同一端口> --serial <同一序列号> --action remove
```

只处理18510–18515，`--probe-port 18510`可限定其中一项；无默认设备或服务端口，不提供任意目标主机。add不覆盖已有映射，部分失败只回滚本次新增；remove仅用于自己已创建的本轮映射，不是全设备清理。adbd列表中名字会规范化为tcp:PORT，实际监听应以设备的ss等只读结果核对为127.0.0.1，不能由列表名称推断；不支持明确localhost的设备不得退回通配绑定。确认失败／端口占用时停止并排查，不改全局ADB、系统网络或防火墙。协议检查器只启动本机模拟对端，CI不会通过它操作设备。

Windows ADB服务的目标tcp:PORT指向Windows localhost；使用Windows Node运行管理／验收脚本，并先确认Windows的127.0.0.1测试端口可达WSL服务。Linux模拟器则使用Linux Node和本机ADB服务。USB转发本身不授予真机权限；本项目给定手机的更新、回环虚构服务与公开虚构凭据范围现已明确获准，其他设备仍需单独明确授权。

在隔离模拟器或明确获准的指定USB手机，可先安装／保留数据更新USB debug并创建这六项映射，转发P0 WebView，依次跑能力、完整TLS与HTTP脚本。移除自己创建的HTTP映射后，强停冷启动并跑HTTP `--offline`，预期请求失败而本地新增／重放仍有效；这里证明映射缺失，不证明飞行模式。恢复映射、再强停冷启动，TLS `--cold-start`应不重新准备凭据就成功，账目保持。不要为期望值清数据。结束后只移除本轮反向映射／CDP转发并停止自己的测试服务，设备网络设置保持原状。

指定手机的执行顺序为：更新前／后核对原生账本、能力诊断、完整TLS、完整HTTP、移除HTTP映射后的强停／`--offline`、恢复映射后的强停／TLS `--cold-start`。每次重启都重新取PID并只更新自己的CDP转发。所有`adb`显式带已有服务端口、设备序列号，安装／启动／强停限定当前用户；脚本由ADB所在Windows环境的Node22+运行。初始账本不要求为空，完整TLS与HTTP各新增123分，映射失败脚本再新增123分，重放不重复增加；冷读不增记录。本轮从1／123到4／492。若CDP连接挂起，先重新启动本包到前台并核对PID／转发，不重启全局ADB，也不操作锁屏或其他应用。

最终凭据冷读通过后，通过「移除虚构凭据」只清理专用别名和prefs内容，运行TLS `--expect-credential-failure`应报CREDENTIAL_UNAVAILABLE、服务无HTTP请求且本地记录不变；再用本地脚本`--expect-local <条数> <分>`只读确认。指定手机结束时保留4条／492分，专用凭据已移除，下次完整测试需重新准备。清理只针对本轮创建的六项反向映射、CDP转发、服务与本包进程，不清数据、不卸载、不重启ADB、不修改手机网络。

本轮候选USB debug路径 `/tmp/travelflow-p0-app-usbprep/android/app/build/outputs/apk/debug/app-debug.apk`，SHA256 `e9a9de4ec3acbf81d3369dc92c4d02a0d9f8218f6e0c793d57214504757ff815`；需重新生成时重新核对摘要和权限，不能要求临时路径永久存在。实际构建、负例、模拟器8条／984分及真机4条／492分的已执行范围与限制见PROJECT_STATUS。未来真实供应商／凭据／跨端同步接口仍不由此探针决定。

## SYN／DNS故障实验（仅专用隔离AVD）

这是诊断入口，不是正式业务或真机步骤。需要Node22+、Python3.9+、已构建的最新emulator debug APK、可root的官方隔离镜像及其iptables。先按前文创建全新专用AVD，名称以`travelflow_p0_connect`开头，不复用用户手机或其他任务实例；本机已有`travelflow_p0_connect35`（API35/default/x86_64）和`travelflow_p0_connect24`（API24/Google APIs/x86_64，使用已核验Chrome119分包）。启动选项添加`-dns-server 127.0.0.1`，只影响此实例，依据[官方DNS配置](https://developer.android.com/studio/run/emulator-networking-dns)。不要修改宿主resolv.conf、系统DNS或防火墙。

先只读核对明确实例的`ro.kernel.qemu=1`、SDK、boot完成及AVD名（新系统为ro.boot.qemu.avd_name，API24为ro.kernel.qemu.avd_name）。确认后仅对该序列号执行`adb -s <序列号> root`及wait-for-device；不重启全局ADB，不修改应用UID。安装最新独立emulator debug；API24须先沿前述步骤验证匹配引擎。例：

```sh
PYTHONOPTIMIZE=1 python3 scripts/check-connect-fixture.py
python3 scripts/android_probe_service.py --tls-fixtures /path/to/fresh-emulator-tls
# 另一个终端；替换为已核对且确属本任务的序列号、专用AVD、SDK及空闲CDP端口
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5558 --expect-avd travelflow_p0_connect35 --expect-sdk 35 --port 19238
```

控制器不会自动root或选择设备；错误设备／AVD／SDK／用户／非debug／非root、已占用映射或专用链均在写入前拒绝，Python优化模式也不会关闭这些检查。工具不安装APK、不清库、不启动模拟器。既有HTTP对端18510须先运行；另需本机回环UDP18516及HTTP18517空闲，不允许通配绑定。API24例改为明确的5560／travelflow_p0_connect24／24／19239；端口只是本轮选择，接手要重新核对。

工具依次冷启动正常HTTP、SYN丢包、DNS取消、DNS总时限及恢复后的正常HTTP，每次按当前PID转发自己的CDP。SYN规则只匹配本包UID及10.0.2.2:18510的新建连接，须先实际看到丢包计数与内核SYN_SENT；DNS仅将此AVD的10.0.2.3:53 UDP／TCP转发到10.0.2.2:18516的宿主回环对端，看到固定虚构名A／AAAA查询才取消。DNS释放时仅返回NXDOMAIN，不访问真实DNS、不发鉴权。终态后核对SYN_SENT已关闭、无追加事件、账本保留和幂等重放；finally只删除本轮新增跳转／专用链、转发并强停本包，已有链不清理。

**读结果时分开两项：**`fixtureAssertionsPassed=true`证明实验和数据保护断言通过；`promptCancellationPassed`才表示1秒内真正取消是否满足。原ProbeStream对照在API24／35的SYN为true、DNS为false；DNS在挂起超过1.2秒时仍无终态，释放后才结束。dns-deadline在越过原6000ms阈值、额外等待6500ms后仍无终态，不能将DEADLINE信号当线程已退出。实验刻意释放查询以结束诊断，没有测出默认DNS最坏等待时间。控制器返回0不代表原传输所有取消目标通过；不得为绿灯改阈值或提前伪造终态。

每次完整诊断在SYN与DNS取消期间各追加123分并重放，正常基线与deadline不写账本；已有记录逐条保护。初始金额不要求0，失败后的已保存记录也不能清掉；本轮具体计数、规则错误与完整TLS／HTTP回归见PROJECT_STATUS。结束后确认专用链不存在、自己的转发与对端停止，再关闭自己的AVD，保留数据；root adbd只在该隔离实例存活期间使用。

DNS入口位于原ProbeStream，但仅debug＋emulator可用，固定随机`.p0-dns.invalid`后缀且不接收业务URL；USB／release返回INVALID_OPTIONS，不添加凭据。生成器开启BuildConfig，编译期release移除DNS目标字符串，check-probe-apk.py对实际release DEX再检查；debug CA仍仅原固定IP。不要将本实验配置安装到用户手机或据此调用真实供应商。

## 可选可取消解析与客户端对照

这是上一节的独立debug对照，原页面按钮仍调用ProbeStream。只有显式`--transport-probe okhttp`才加入ProbeAsyncStream与固定OkHttp Android5.3.2、MiniDNS core1.1.1 debug依赖及许可／NOTICE，默认emulator、usb和所有release不加入实验客户端；不是正式选型。使用上一节两台明确的专用AVD、DNS启动参数、root adbd及既有数据，不覆盖或清库。

必须生成匹配的独立证书和工程，目录应不存在：

```sh
python3 scripts/prepare-probe-tls.py --output /tmp/travelflow-async-tls --transport-probe okhttp
node scripts/prepare-android-probe.mjs --output /tmp/travelflow-async-app --tls-fixtures /tmp/travelflow-async-tls --transport-probe okhttp
```

仍按前文JDK21／SDK36流程构建debug、unsigned release和完整debug lint。打包检查命令额外添加`--transport-probe okhttp`，对端使用该新TLS目录启动。此配置仅emulator可用，usb＋okhttp或证书／工程配置混用在创建目标目录前拒绝；不要用上轮默认CA目录假装匹配。

debug仅在原IP域之外增加精确`valid.p0-dns.invalid`的测试CA信任，明确includeSubdomains=false、cleartextTrafficPermitted=false；叶证书增加该DNS SAN，错误／过期／不信任证书仍独立。release只保留系统CA和禁明文，实际APK还检查实验DNS、插件、OkHttp／MiniDNS客户端不进入release；ACCESS_NETWORK_STATE仅可选debug声明。许可与NOTICE只在debug资产中，未注入系统CA。扩大DNS子域信任的实际APK负例已被拒绝、未安装。恢复APK因增量重打包布局变化而摘要不同，已核对全部条目内容及同一有效签名；实际运行包与恢复包摘要分别见PROJECT_STATUS。

向已核对的专用AVD保留数据更新安装debug，保持上一节的基础回显／TLS服务运行，然后：

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5558 --expect-avd travelflow_p0_connect35 --expect-sdk 35 --port 19238 --client okhttp
```

API24替换为其明确实例5560、travelflow_p0_connect24、SDK24及端口19239。完整对照包含普通HTTP、SYN、保留系统解析的对照、自动可取消解析、DNS总时限、域名HTTPS／流式边界及恢复后的普通HTTP。`dns-system`预期保留已知取消不足，不能把`fixtureAssertionsPassed`当所有分支取消通过；自动分支的DNS取消必须一秒内，6000ms阈值后6500ms检查时须已发终态。自动分支资源计数归零后、DNS对端尚未释放时，还须成功启动并完成新HTTP请求。每组完整诊断在三次取消实验各追加123分／幂等重放，初始账本不限；原条目须保持。

API29+自动分支使用平台DnsResolver与CancellationSignal；旧分支现在由MiniDNS core解码A／AAAA、CNAME及TCP帧，本项目持有可关闭UDP／TCP I/O，替换上轮固定A报文实验。每次请求从当前Network的LinkProperties读取DNS服务器，并绑定DNS／HTTP套接字，平台查询也传同一Network；没有公共DNS回退。CNAME循环最多8跳，错误ID／问题不采纳，不缓存或补搜索域。外层6000ms总时限关闭实际资源后才发终态。固定域直连返回10.0.2.2，AAAA默认无记录；随机tf前缀继续挂起，其他名字立即否定、不转发。URL保留原域名，TLS仍使用平台信任与默认主机名校验；别名不增加CA信任域。

这仍不是完整生产DNS实现：已有受控多服务器预算证据，缓存、搜索域、类型份额／部分成功、真实IPv6网络、代理／Private DNS、VPN及网络变化仍需评审和验证。可选客户端遇代理或活动Private DNS明确拒绝，不能绕开系统配置；API35已补严格配置下新请求拒绝与原设置恢复，未证明DoT兼容。不要把这个实验限制写成用户已接受的正式支持范围。

只复验凭据／TLS／SSE的增补，可在完整命令末尾加`--case tls`，不新增账目；会移除／重建专用公开虚构凭据。预期缺失凭据不发请求、401／307／503、证书拒绝、分块／截断／Last-Event-ID恢复、握手和读取取消／超时、总时限、立即取消、并发和错误ID拒绝均满足断言，请求结束后工作项／解析／DNS套接字／HTTP调用／连接计数归零。它只证明固定对端上的组合能力；真实供应商、代理、切网和正式凭据策略仍未完成。

本轮最终专用API35为10条／1230分，API24为7条／861分，具体来源及原客户端回归见PROJECT_STATUS；再次复验按已有数据计算，不能清库凑期望值。最后按上一节清理本轮链、自己的转发及服务，关闭自己的实例，保留数据。若需再次生成，临时目录和两天证书都不作为接续前提。

## 契约与设计快照更新

权威数据契约在电脑仓库contracts，移动侧vendor/contracts保存固定版本。根目录执行 `node scripts/import-contract.mjs --source <电脑仓库Git副本> --commit <完整40位提交SHA>`，仅显式更新时需要此副本；导入前验证上游摘要，再运行三项检查、审阅差异并提交。当前导入器只支持实验ledger-v1，不是未来同步协议协商工具。既有契约版本不可原地改写；新规则需先由两端评审版本与迁移。

vendor/design为固定提交样式快照，更新时逐文件对照上游，更新ORIGIN摘要并审阅主题／按钮状态；不能把复制等同实时共享。src/domain/ledger.ts由移动端维护，受共享样例约束，不会自动跟随桌面Python实现。



## 旧系统DNS协议与代理拒绝的增补验收

前提仍是上一节已匹配的可选工程／TLS材料及专用AVD。JVM协议检查只需要JDK21、Python3.9+和生成工程解析的MiniDNS Jar，不启动ADB、不访问公共DNS。导出生成工程解析的依赖后，在仓库执行（`$PROBE_APP`自行设为仓库外的该工程路径，Java命令使用JDK21）：

```sh
(cd "$PROBE_APP/android" && ./gradlew :app:exportDnsCodec --no-daemon)
python3 scripts/check-dns-codec.py --jar "$PROBE_APP/android/app/build/probe-deps/minidns-core-1.1.1.jar"
```

预期`passed=true`且26组通过：原12组覆盖A、CNAME、UDP转TCP、AAAA解码、污染地址的错误ID／问题响应过滤、畸形包、循环、NXDOMAIN、截断TCP及UDP／TCP实际取消；新增14组覆盖多服务器丢包／SERVFAIL／REFUSED回退、连续错误ID、UDP与TCP共用预算、A与AAAA／CNAME共享总期限、已过期拒绝、清理后结果过期及备用TCP取消。TCP取消还须由对端观察关闭，不能只看Future状态。主机预算用800ms／120ms（TCP回退切片300ms），不等于Android实验阈值；清理后过期用例故意在计数钩子阻塞，不声称能抢占任意阻塞清理。它不证明Android或真实IPv6路由；临时class文件和端口自动清理。`PYTHONOPTIMIZE=1 python3 scripts/check-connect-fixture.py`另执行12项本机协议／设备拒绝／监听独占、无线与Private DNS原值／部分失败恢复及对端关闭归因检查。

完整`--client okhttp`在API24自动加入协议组；API29+使用平台分支，不用这组测试冒充旧分支。只重跑协议组时：

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5560 --expect-avd travelflow_p0_connect24 --expect-sdk 24 --port 19239 --client okhttp --case codec
```

仍需已核对的root adbd、`-dns-server 127.0.0.1`启动参数和匹配TLS对端。仅此AVD的UDP／TCP53经专用链到宿主127.0.0.1:18516，不修改宿主DNS或防火墙。预期CNAME与TCP回退的域名HTTPS成功，Host／SNI仍是原valid域；循环／截断／不符合固定IP策略的AAAA结果失败且没有HTTP；TCP挂起手动取消一秒内、总时限约6000ms，单终态、资源归零且对端实际观察关闭。协议组只读账本，会准备公开虚构凭据。控制器finally删除自己的UDP／TCP规则、转发并强停本包；TCP对端允许TIME_WAIT后重启但拒绝已有监听器。

代理拒绝与恢复单列执行：

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5560 --expect-avd travelflow_p0_connect24 --expect-sdk 24 --port 19239 --client okhttp --case proxy
```

API35替换为5558／travelflow_p0_connect35／35／19238。工具只在指定私有AVD临时配置127.0.0.1:18510；已有代理或PAC时拒绝，不替换配置。预期PROXY_UNVERIFIED、无HTTP、无账本变化，随后精确恢复五个代理设置并冷启动正常HTTP；两段都通过才记通过。Android会将http_proxy旧键转换为global_*，仅删原键不足以清除代理；工具先设置系统认可的空代理，再恢复原值和原来不存在的键，支持空字符串参数。此项证明明确拒绝与测试恢复，不是代理转发支持，不可用于真机。

主机26组由CI的可选配置实际运行；三组CI仍只做构建／lint／打包和主机检查，不运行模拟器或root。当前实际Android证据与账本计数见PROJECT_STATUS；手机未安装这个实验配置。

## 多服务器DNS共享期限（仅旧系统专用AVD）

沿用已匹配的可选debug工程、TLS材料／服务、Node22+、Python3.9+及root专用API24 AVD；安装前仍须核对确切归属、SDK、提供方与进程ABI。显式运行独立的只读组，不自动加入all，也不切换无线或设置代理：

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5560 --expect-avd travelflow_p0_connect24 --expect-sdk 24 --port 19239 --client okhttp --case budget
```

控制器只在宿主127.0.0.1新增UDP／TCP18518备用对端，主对端18516和控制18517沿用；这些端口须空闲。闭合的`resolver:'fixture-pair'`只允许旧分支的固定`dns-valid`，绑定已选Network后直接查询10.0.2.2的这两个端口；不接收任意DNS地址，不写AVD的DNS／iptables规则，不更改宿主网络。API29+拒绝该选项，`--case tls`包含这一拒绝检查。默认auto仍读取当前LinkProperties的实际DNS列表，不能把同IP不同端口的双对端证据当成真实多DNS网络验收。

Android旧解析器现在共享请求创建时确定的6000ms绝对期限（drip实验2500ms）；UDP、TCP回退、后续服务器、A／AAAA及CNAME都不重置它。有备用服务器时，当前服务器的单次UDP＋TCP最多取剩余预算的`1/剩余服务器数`且不超过1000ms；最后服务器可用全部余量。1000ms是实验策略，未定正式产品阈值；独立helper的便捷构造仍默认10秒。A后AAAA顺序未改，没有类型保底份额或部分A结果返回。

预期首台drop／SERVFAIL／REFUSED／转TCP后停顿时备用实际接手A及AAAA，并完成原域HTTPS、Host／SNI、公开虚构授权和三段中文；NXDOMAIN立即DNS_FAILED且不查询备用、不发HTTP；两台drop约6000ms为DEADLINE。备用查询中取消一秒内退出，真实应用FD与工作项／解析／DNS套接字／HTTP／监听计数归零；健康首台不查询备用，后续请求可正常使用，无晚到事件。完整账本快照前后相同。会准备公开虚构凭据，不是纯粹零写入设备；异常路径保留在途事件与已有检查证据。finally只移除自己的CDP转发并强停本包，关闭本轮DNS对端，不清数据。


## 请求进行中的网络丢失／重建（仅专用AVD）

承接上面的可选debug工程、匹配TLS对端及明确的root专用AVD，显式运行此组才会改变该AVD的无线开关；默认all／tls／codec／proxy不执行切网。前提是飞行模式0、wifi_on与mobile_data可读为0或1，且当前存在可用的虚拟网络；不要把这个入口用于手机或其他AVD。保持Node22+、Python3.9+、既有UDP／TCP DNS启动参数及固定对端服务。

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5560 --expect-avd travelflow_p0_connect24 --expect-sdk 24 --port 19239 --client okhttp --case network
```

API35替换为5558／travelflow_p0_connect35／35／19238。控制器先验证设备与应用归属，再保存Wi-Fi／数据开关及mobile_dataN键，通过svc停用两类无线；不切换飞行模式、不改宿主网络。正常、失败和部分执行均恢复原开关及键的存在性。网络丢失正例仍须实际看到当前Network为空，不能只凭设置值；恢复正例先观察同一Network连续750ms，再要求真正的域名HTTPS成功。这个稳定窗口不是服务可达性判据，任何恢复请求失败仍使该次检查失败，并记录具体阶段、终态、Network与DNS对端状态，不自动重试。

API24覆盖挂起UDP DNS、转TCP后的DNS与TLS读取；API35覆盖平台DNS与TLS读取。每个阶段须先看到对端挂起或首块，确认绑定Network与监听已注册，再关闭无线。预期旧请求单终态、监听及原生工作项／解析／套接字／调用／连接归零；控制器还检查本包UID在固定对端上不再持有非零inode的套接字。事件提供networkLostMs，可与elapsedMs计算通知到终态，不能把切换svc开关的系统耗时算成取消耗时。平台共享DNS服务的后台资源不在本包FD检查范围。

断网可能阻断FIN，使对端半开；在应用FD已归零之后，工具可单独清理自己持有的DNS TCP对端，记为tcpFixtureClosed，绝不算成tcpPeerClosed。重置对端模式前须等它确已退出。后续新请求须绑定重建后的新Network、通过原域名Host／SNI及授权／中文流检查；全部旧请求在后续网络变化后仍无新事件。没有自动重发旧请求或全局绑定应用进程。

每阶段在离线状态新增固定123分并重放，逐条保护旧记录；再关闭无线、强停本包并冷启动，比较完整旧快照，联网应NETWORK_UNAVAILABLE而本地仍可新增／重放。恢复原设置后再次冷启动正常HTTP。完整组API24新增4条、API35新增3条，原始金额不限；失败前已保存的记录保留。finally还恢复无线设置、删除自己的故障链／转发并强停本包；操作者最后停止自己启动的服务和AVD，保留数据。

`PYTHONOPTIMIZE=1 python3 scripts/check-connect-fixture.py`现在有12项检查，另含Private DNS原值／存在性及两种部分写入失败恢复；包含无线原值与缺失键恢复、部分写入失败恢复、飞行模式前置拒绝，以及主动对端清理不冒充peer_closed；不连接ADB。JVM26组及既有可选TLS／codec检查继续可用，终态资源断言增加networkWatches。三配置CI只运行这些主机检查与构建／lint／打包，不执行切网。实际覆盖为蜂窝虚拟网络断开／重建；并存Wi-Fi／蜂窝、VPN、真实供应商和真机切网未验。API35首次恢复请求失败及复验边界见PROJECT_STATUS，不能删去失败来宣布完整切网支持。


## 恢复首请求的只读诊断（仅专用AVD）

沿用上一节最新可选debug APK、TLS对端、明确AVD／root adbd与无线前提。本入口会切换该AVD的无线，不写账本；不适用于手机。每组五次交替DNS挂起／TLS读取，恢复后只等Network出现，等待200ms并释放旧DNS回复，再发首个域名HTTPS，不经过750ms稳定窗口。全部首请求无论成败都保留，再以不同ID执行稳定后的对照，禁止自动重放或删除失败结果。

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5558 --expect-avd travelflow_p0_connect35 --expect-sdk 35 --port 19238 --client okhttp --case reconnect
```

报告的fixtureAssertionsPassed只表示诊断／资源／数据保护断言通过；还要独立看firstRequestFailures和allImmediateRequestsPassed。每个周期有原请求、网络出现时状态、首请求事件／资源／对端观测与稳定后不同ID请求，正常首请求必须核对原域名Host／SNI、授权和三段中文流；原请求与首请求均不得再追加事件。后续对照／断言失败时，脚本输出已有部分JSON，控制器保留该场景报告并非零退出；部分报告不能当完整验收通过。前后完整账本快照须一致，原始金额不限。读取时先观察本包固定对端FD为正，停止后须归零；平台共享DNS服务不在本包FD范围。所有退出仍恢复无线原状态及键存在性、自己的规则与转发，强停本包；操作者停止自己启动的对端与AVD。

只验证“错误被保留”的闭合负例，将命令改为`--case reconnect-negative`：一周期内首请求刻意使用已有http-error模式返回503，稳定后以不同ID正常请求。预期fixtureAssertionsPassed=true、firstRequestFailures=1、allImmediateRequestsPassed=false，首请求HTTP_STATUS／503仍在报告内；这不是原历史故障复现，不可当首请求成功。两组都只读账本、会准备公开虚构凭据；默认all和原network组不自动执行这些诊断。错误物理serial在任何ADB调用前拒绝。

新可选插件事件附networkPhase、设备clockEpochMs及平台DNS的rcode／错误码／errno；未触发或不适用为-1。resources附当前DNS服务器数量与代理／Private DNS布尔状态，控制器state附hostEpochMs。阶段是最后观察到的活动，不能仅据阶段标签判根因；时钟采样也有先后延迟。不要为诊断打印URL、请求头、凭据、证书或底层异常原文。最新debug APK和资源断言是前提，旧包不保证这些字段存在。API24可用5560／travelflow_p0_connect24／24／19239验证兼容；平台DNS数值错误诊断仅API29+。

本轮API35两种时序共15次正常尝试未复现历史失败，保留为待证据，见PROJECT_STATUS；不需要接手后默认重跑15次。复发时保留当次完整诊断，并分别判断原终态、当前Network变化、解析码、TLS／HTTP阶段与对端结果；不能将后续成功覆盖首个错误，也不能凭750ms稳定窗口宣称生产网络已就绪。


## 解析维护评审的只读核对

本轮方案入口是ANDROID_FRAMEWORK_REVIEW的“维护责任、已确认地址范围与辅助进程对照”。核对环境只需能读本仓库和联网访问文中固定版本源码；无需SDK、ADB、真实凭据或运行服务。先读维护责任表，再对照本地当前分支：

```sh
rg -n 'FLAG_EMPTY|getDefaultProxy|isPrivateDnsActive|new CodecLookup|Dns.SYSTEM' prototypes/okhttp-probe/ProbeAsyncStreamPlugin.java
rg -n 'resolveType|TYPE.AAAA|retrySliceNanos|DeadlineExceeded' prototypes/okhttp-probe/CancelableDnsLookup.java
```

预期平台分支仍调用FLAG_EMPTY的DnsResolver、旧层仍A后AAAA且无应用缓存／搜索域，代理／活动Private DNS仍拒绝。外部固定OkHttp5.3.2源码Jar核对Dns.kt、OkHttpClient.kt与RouteSelector.kt；固定android-15.0.0_r1核对DnsResolver.java的查询／结果聚合及Network.java的getAllByName。源码说明接口和维护责任，不能冒充Android行为验收；无需为只读评审重启模拟器或重跑全部历史验收。辅助进程已有下一节的闭合运行入口；只读源码核对不代替该Android组。

## 旧系统系统解析辅助进程（仅可选debug／专用AVD）

用户已确认预设服务商＋高级自定义地址、优先完整域名／局域网地址、默认HTTPS及凭据按目标隔离；正式配置尚未实现，实验不开放任意URL／密钥。继续沿用上面的可选okhttp工程生成命令、匹配TLS材料／固定对端、JDK21／SDK36、Node22+／Python3.9+及明确归属、root adbd的专用API24 AVD；生成工程／证书在仓库外。默认auto仍用MiniDNS，只有闭合的os-worker才将固定域名交给本包私有服务的Network.getAllByName；API29+拒绝此选项。

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5560 --expect-avd travelflow_p0_connect24 --expect-sdk 24 --port 19239 --client okhttp --case worker
```

仍需`-dns-server 127.0.0.1`启动、宿主127.0.0.1的18510–18517及DNS TCP端口可用；控制器只在该AVD建立既有UDP／TCP53专用链，不改宿主或其他设备。worker组不自动加入all，不切无线／代理，不写账本；会准备公开虚构凭据。包必须是当前生成器新建的可选debug：新服务仅此配置存在，非导出、`:p0_dns`独立进程、正常应用UID，默认emulator／usb及release均不含服务／辅助类，不增加权限或CA信任。

预期14项通过：原域名HTTPS及三段中文、挂起DNS手动取消／约6000ms总期限、意外终止辅助进程、三种终止之后旧DNS仍挂起时的新ID成功、绑定期间取消、三次立即取消、三类错误证书拒绝。绑定负例仅用os-worker-bind-delay将辅助进程的onBind固定延迟400ms，不接收任意延时。控制器仅在worker组开放本机worker-exit；它必须先核对本包专用进程名和UID，再终止该辅助PID，不能以它操作主进程或其他设备。取消／绑定取消分别须在1秒／1.5秒内检查到结束；总时限预期5900–7000ms，这些是本实验验收窗口，不是硬实时保证。

开始前须实际看到固定随机DNS名挂起、本包辅助PID及一条绑定；结束检查绑定／工作项／监听归零、辅助进程不在、主应用PID不变、完整账本快照逐条一致、只有一个终态且无晚到事件。服务解除绑定后结束自身，调用方等待对应Binder死亡；不以stopService、Future或普通断连代替实际退出，也不接收外部待终止PID。系统共享DNS服务可继续处理旧查询；这项实验只证明本包辅助工作结束。当前API24默认codec与API35平台TLS回归入口保持可用，后者另检查两个os-worker选项被拒绝；已增补下一节两组只读网络丢失与API35严格Private DNS新请求拒绝，仍未证明代理／有效DoT／动态配置变化或所有进程竞态。

失败时JS尽量保留在途事件／资源与可取到的对端状态，父控制器保留匹配场景的部分报告；读不到的项显式标记，不能把未观察到当零。ADB空错误会给出退出码及固定命令前缀；首次一次内核读取失败的实际边界见PROJECT_STATUS。finally删除本轮链／转发并强停本包；最后停自己启动的对端与AVD，保留数据，不重启全局ADB。

## 辅助路径网络丢失与严格Private DNS（仅专用AVD）

沿用上一节当前可选debug工程、匹配TLS对端、Node22+／Python3.9+与已核对的root专用AVD，SDK／工程／证书均在仓库外。两个组只读比较完整账本，会准备公开虚构凭据；不自动加入all，不用于手机，端口／规则／转发须无现有占用。

```sh
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5560 --expect-avd travelflow_p0_connect24 --expect-sdk 24 --port 19239 --client okhttp --case worker-network
python3 scripts/run-android-connect.py --adb "$ANDROID_HOME/platform-tools/adb" --serial emulator-5558 --expect-avd travelflow_p0_connect35 --expect-sdk 35 --port 19238 --client okhttp --case private-dns
```

先后运行，沿用18510–18517对端；第一组只允许API24–28的辅助路径，显式临时关闭本AVD无线／数据后精确恢复，原飞行模式必须0。实际覆盖DNS挂起、TLS读取两阶段：开始须看到本包辅助PID／绑定及正确随机DNS名，或读取首块与应用FD；终态NETWORK_LOST、监听／绑定／工作项／辅助进程与应用FD归零，离线新请求NETWORK_UNAVAILABLE。恢复后Network标识改变，新ID通过原域HTTPS／SNI／授权／三段中文，DNS阶段旧回复仍未释放，旧事件不得追加。主应用PID和完整账本前后相同；不执行原network组的123分写入或冷启动步骤，未证明并存网络无缝切换。

第二组只允许API28+，本轮实际API35平台分支。启动前若已有严格模式或非空服务器名即拒绝；只临时设置固定dot.p0-dns.invalid及hostname模式。此名的A／AAAA只由回环虚构DNS回答10.0.2.2，可能的本AVD10.0.2.2:853连接用专用P0_DOT_PROBE链导向既有18515握手停顿对端；不接收任意DNS服务器、不改宿主网络或CA，应用CA域也不增加dot。检查实际LinkProperties严格标志后，三个新请求均PRIVATE_DNS_UNVERIFIED且没有应用DNS／HTTP／辅助工作；先恢复Private DNS原值与键的存在性，再清理规则，实际运行标志清除、原域HTTPS恢复、主PID／账本不变才记通过。

引导查询、853计数与握手观测单列报告；本轮均未观察到，不把这一段算DoT通过。严格LinkProperties状态是本次拒绝验收的正例，验证范围仅“新请求启动前”的拒绝及恢复，不涵盖有效加密解析、API28、机会模式或请求中的配置变化。最终API35完整TLS回归仍单独执行`--case tls`。SDK、构建、运行与CI结果分别见PROJECT_STATUS。

`PYTHONOPTIMIZE=1 python3 scripts/check-connect-fixture.py`现有12项，新增Private DNS原值／缺失键恢复、原值被修改后抛错的两种恢复、已有严格配置无写入拒绝，并通过真实回环UDP验证固定DoT引导名白名单；两个新case的物理serial在任何ADB调用前拒绝。内核状态读失败继续使验收失败，不将缺失数据当零、不自动重试；ADB错误会附退出码、固定命令前缀、stdout字节数及有界stderr。finally精确恢复设置、移除自己的规则／转发并强停本包；最后停自己的AVD和对端，保留数据，不重启全局ADB。

## 正式主线与P1宿主候选验证

先读[ANDROID_FRAMEWORK_REVIEW](ANDROID_FRAMEWORK_REVIEW.md)的主线决定与门槛，再读[P1_LOCAL_DATA_DESIGN](P1_LOCAL_DATA_DESIGN.md)：第10–18节为已确认语义与旧固定证据，第19节为104项有界入口／调度，第20节为四族46项及临时SQLite23项。基础值检查不写存储，check:p1-store只创建并删除自己的标记虚构库。无需SDK、ADB、真实数据库、设备或凭据；未注册正式桥接API。

在仓库根目录用既有Node22+／pnpm依赖执行`pnpm check:contracts`、`pnpm check:ledger`、`pnpm check:p1-review`、`pnpm typecheck`。前三者分别预期固定快照通过、14组既有汇总样例通过，以及原评审JSON输出6组只读金额、2组时区换算、2组跨日算术和12项源码场景编目；后者预期类型通过。原JSON已经被电脑逐字节核对，保持其desktop_joint_review=pending等历史字段；命令的python_backend_executed=false／mobile_write_scenarios_executed=0只描述本地检查执行范围。当前收到电脑报告、移动方向复核及候选状态以设计第8／9节为准，不为消除pending改写固定输入；无需本机重建APK或重跑历史模拟器。

可将JSON复制到仓库外，修改金额预期、日期、跨日偏移、重复场景ID或伪造联合通过，再运行`node scripts/check-p1-review.mjs PATH`，预期非零退出；不要为修复检查而盲改预期或将pending改为已通过。该检查器不会联网验证源文件blob、执行JSON中的业务步骤或生成共享协议。复核还应能区分原操作回执与当前分支状态、删除后重放与过期基线拒绝，以及“旧数据可读”与“新写入有效”。下一步按设计第9节与路线图P1细化共同格式／向量、接口和恢复设计，不再等待首次电脑侧评审转交。

独立值候选入口为`pnpm check:p1-values`，默认读取[原74项JSON](fixtures/p1-value-cases.json)与[补充14项](fixtures/p1-value-boundaries.json)，Node核对预期并冻结输入，再以Python标准库独立计算；预期88项一致、29个值接受／59个拒绝，报告两份资料计数、版本和候选词表策略。需要Node22+、Python3.9+与IANA时区资料，无新增第三方包；P1_REVIEW_PYTHON可指定解释器路径，不附shell参数。缺解释器／时区资料失败，不跳过。`node scripts/check-p1-values.mjs PATH`只核对指定单文件；省略参数才同时检查两份。

两适配使用同一[精确拼写词表](../../prototypes/p1-values/time-zone-ids.json)，只登记本轮隔离样例的5个名称，不代表正式产品仅支持这些时区。Node值文件新增同目录JSON依赖；Python可用`python3 scripts/check-p1-values.py CASES_JSON ZONE_IDS_JSON`指定词表，主检查器已显式传参，单独运行Python只输出适配结果，不自动核对预期。向电脑侧转交新修订时保留完整文件组，旧3100d32证据副本保持原字节。E01／E02目标均为booking_range，E03及未登记别名为zone；不能改坏新预期来保留旧缺口。

该命令运行的是两个候选值适配，不是电脑后端或Android原生实现，输出应保持desktop_joint_contract=pending、android_native_executed=false、storage_executed=false、raw_json_decoder_verified=false。它不验证原始JSON精度／重复键或规范化字节，不读写账本、不查询真实回执、不执行删除恢复／迁移；完整命令中的原有字段仍需保留。原型不进入APK，CI仅增加同样的主机只读候选检查。

原始字节候选入口为`pnpm check:p1-json`，前提Node22+、pnpm12.6.0、`pnpm install --frozen-lockfile --ignore-scripts`及Python3.9+标准库，不需要IANA资料。默认读取[原58项JSON](fixtures/p1-json-cases.json)及[补17项](fixtures/p1-json-boundaries.json)，预期75项、25接受／50按预期拒绝，Node与Python一致，并分别报告两份计数；输出desktop_joint_contract=pending、canonical_bytes_verified=false、Android／存储false。原58项已收到独立接受，容器pending仍保留其原始字节／联合定版边界。根开发依赖jsonc-parser3.3.1为MIT，固定锁文件，来源／选型限制见设计第13节及[第三方记录](../../THIRD_PARTY_NOTICES.md)；不进入生成APK。

`node scripts/check-p1-json.mjs PATH`只检查指定单份副本，省略参数才读两份；可在仓库外改坏RAW1型非整数或有序拒绝的预期、重复ID、hex或伪造共同接受，预期非零退出，两份之间ID重复也拒绝。P1_REVIEW_PYTHON可指定解释器可执行路径，缺少即失败、不跳过。`python3 scripts/check-p1-json.py PATH`只打印独立适配结果，不自动核对预期。交电脑侧应取完整Node原型／入口、Python参考、两份原始资料、根package.json／锁文件，在临时独立目录安装固定开发依赖，不覆盖旧证据副本或使用相邻路径。诊断树不是规范化字节，通用数字保真不代表完整命令有效；数字资源限额、正式解码器、JCS／摘要、完整写入与原生仍未验收。设计第15节Q01–Q12只供语义评审，不能写成75项已经执行完整命令。

纯消费补丁入口为`pnpm check:p1-patch`；同样需Node22+、pnpm12.6.0及Python3.9+标准库，不需要IANA、数据库或设备。读取[70项资料](fixtures/p1-patch-cases.json)，按固定baseline展开各例，预期33接受／37拒绝，两路一致且输入不变；输出storage／Android／durable_receipts／raw_command_decoder／resource_limits／canonical_bytes均false。这是已解码可信虚构基线上的计划，不是完整命令、鉴权或数据库执行；无变化需回执只输出required-not-persisted。

`node scripts/check-p1-patch.mjs PATH`核对仓库外副本，`python3 scripts/check-p1-patch.py PATH`只输出独立参考结果；缺解释器直接失败。可以改坏预算解除、未知币种、无变化回执或备注编辑预期、重复ID和联合版本，预期非零退出。向电脑转交时保留独立Node候选、两份检查器、资料及根命令入口；不导入电脑源码、不覆盖旧证据。第17节文本／预算提案及独立查询结果还须分别核对，不能用70项通过声称查询、写库或资源拒绝不写库已验证。

有界组合入口为`pnpm check:p1-boundary`，需要Node22+及根冻结依赖，不需要Python、IANA、数据库或设备。预期55项原始输入＋42项流程＋7项调度均通过；共享版本null，真实认证／持久回执／SQLite事务／Android／规范化字节仍false。脚本无参数，只读固定[组合资料](fixtures/p1-boundary-cases.json)与既有补丁基线；配置字节／深度／token／标量／词形和全局／作用域队列的计数定义见设计第19节。断言失败或依赖缺失应非零退出，不改坏预期来消除失败。

复现时取完整prototypes/p1-boundary目录、既有p1-json／p1-patch候选与所需资料、检查入口、根package.json／锁文件；jsonc-parser仍固定3.3.1，仅宿主开发依赖。补丁模块新增checkPatchFields供有界入口复用，原70项预期不改。只有同一JS运行时默认实例共用调度池，不是跨进程或Android并发证明；测试使用可控Promise和适配spy／提交陷阱，不运行真实认证／SQLite。104项是本地组合门禁，不新增一次强制跨仓往返。

`pnpm check:p1-families`读取[46项资料](fixtures/p1-family-cases.json)，预期19接受／27拒绝，接受例另验证内存回执视图先查；四族共11种命令出现在能力响应。仅为有界计划，不持久化；预约使用当前宿主tzdb和五项fixture-only词表，非全球支持范围。需要根冻结依赖，脚本无参数。

`pnpm check:p1-store`需要Node22.16+的node:sqlite及POSIX宿主（本轮Linux／WSL）；不下载依赖，不开设备或服务。预期23项通过并输出实际SQLite版本，真实认证／Android／断电磁盘满／正式存储采用均false。它仅在系统tmp内创建有PURPOSE和fixture_*标记的目录，结束后清理；请勿把真实旅行数据传入实验适配。检测错误标记／数据库缺失时拒绝，不替操作者新建空库。进程中断只在本脚本创建的子进程内对自身SIGKILL；原生Windows不静默跳过，可在WSL执行。

SQLite检查包括真实表行／total_changes、独立连接锁竞争、四个提交前故障点、提交后响应丢失和重开、提交前后子进程退出；失败时查看断言，不删减场景或把unknown改成未提交。node:sqlite目前只用于宿主隔离证据；同步执行器没有替代Android原生适配或完成其取消／线程验证。参见设计第20节的准确边界与[Node固定版本接口依据](https://github.com/nodejs/node/blob/v22.16.0/doc/api/sqlite.md)。

`pnpm check:p1-history`同样需要Node22.16+及根冻结依赖，脚本无参数，无需设备、Python或个人文件。预期60项通过，输出real_legacy_file_adapter／migration_or_incremental_sync／inferred_legacy_deletions／real_authentication／android_native_executed均false。检查只在自建临时库验证消费／回款显式恢复及一次有界的已解码虚构历史初次映射，最后清理自己创建的目录；实际电脑文件适配和迁移未实现。样例由脚本中的固定虚构数据及既有冻结基线构造，不接受真实旅行路径。复现须取新增restoration.mjs／p1-store/legacy.mjs、修改后的commands／sqlite与检查入口，不能只复制单个检查脚本。

当前临时库PURPOSE／内部格式为v2／2；历史v1拒绝，不自动升级或删库。恢复需新operation_id、当前基线、明确来源修订和活动墓碑；重复原操作仍只查回执。映射只允许emptyFixtureState的全空初始目标；重复相同批次不回退本地更正，改历史或追加版本会冲突。故障注入／争锁／重开与拒绝不写行证据见设计第21节，不把内部格式或fixture_format_version当成共享协议版本。

`pnpm check:p1-canonical`需要根冻结依赖、Node22.16+和Python3.9+标准库，不需要IANA、SQLite、设备或个人文件。预期103个固定向量（85接受／18拒绝）、18组语义关系、6项Node格式集成通过；打印共享版本null，full_jcs_or_ijson／python_full_command_validation／storage_fingerprint_adopted／real_authentication／android_native_executed／synchronization_executed均false。逐条核对固定JSON文本、UTF-8 hex和SHA-256，不重新生成预期。Python仅独立编码显式validated_intent及原语；Node另验证该投影与原始命令一致，不当电脑后端的完整校验已执行。

可用`node scripts/check-p1-canonical.mjs PATH`检查仓库外资料副本；`python3 scripts/check-p1-canonical.py PATH`只输出独立编码结果。Python路径沿用P1_REVIEW_PYTHON，缺失直接失败不跳过；引用原check-p1-json.py为严格原语解码参考，须一起保留。复现需取p1-canonical／p1-boundary／p1-zones／p1-json／p1-patch／p1-values目录、依赖基线、固定103项、两检查器与根入口；编码不读真实库，不升级格式2或改变旧回执比较。改坏固定字节／hex／SHA、相等关系、显式投影或伪造联合通过元数据应非零退出。规则、独立性边界和一次统一跨端验收清单见设计第22节。

时区检查运行 `pnpm check:p1-zones`。需Node22.16+、根冻结依赖、Python3.9+及包含tzdata.zi和TZif的系统目录（Linux／WSL）。支持P1_REVIEW_PYTHON。脚本报告345个Zone、253个Link、实际规则版本、所选时刻的偏移差异及临时SQLite预约重放结果。精简系统可能只安装地区规则文件。固定偏移样例检查地区名，缺少的别名文件会在 python_missing_names 中列出。差异名单随运行环境变化。复制当前命令／事务候选时还需prototypes/p1-zones目录。

复核快照时从[固定IANA归档](https://data.iana.org/time-zones/releases/tzdata2026f.tar.gz)取得文件后执行 `python3 scripts/build-p1-zone-catalogue.py /path/to/tzdata2026f.tar.gz | cmp - prototypes/p1-zones/catalogue.json`。固定归档摘要记录在生成器和产物中。日常CI直接使用仓库内快照，离线可运行。新版本需显式更新来源、内容校验及能力标识。[设计第24节](P1_LOCAL_DATA_DESIGN.md#24-iana名称目录与预约解析版本)

## 下一项调查入口与跨仓协作

统一验收结论在设计第23节。用Node22.16+、pnpm12.6.0在根目录冻结安装后运行 `pnpm check:p1-desktop-source`，脚本自行创建带标记的桌面格式文件与移动临时库，无需文件参数。通过时输出 `Desktop SQLite fixture: ... passed.`。旧格式2的导入事务可用 `pnpm check:p1-history` 复验。接手入口见[原生事务与票据恢复复验](#p1原生事务与票据恢复复验)与[移动路线P1](PRODUCT_ROADMAP.md)。

固定8.6.0源码的CapacitorHttp仍是整包读取后resolve，公开接口没有单请求取消；需要自建原生适配的依据未变。流式／TLS／DNS／网络丢失／辅助进程与严格Private DNS拒绝的实际覆盖统一见PROJECT_STATUS；API35首请求及ADB采样异常仍未定因，真实凭据／供应商与动态网络配置仍未覆盖，不默认追加同类实验。服务地址、分级支持及锁屏使用规则已确认，正式凭据生命周期、数值最低支持版本与发布组合仍需设计和验收。参考[官方HTTP接口](https://capacitorjs.com/docs/apis/http)，仍以固定依赖源码和实际运行结果为准。

电脑端由另一会话负责。完整业务清单与保护约束见[接口能力矩阵](https://github.com/wuqiuwangtian/TravelFlow-AI/blob/main/docs/internal/MOBILE_CAPABILITIES.md)、[跨端总计划](https://github.com/wuqiuwangtian/TravelFlow-AI/blob/main/docs/internal/MOBILE_CONTINUITY_PLAN.md)。本地读写离线完整、联网后手机独立调用在线服务、双方在线直接同步已确定；无常驻应用服务器，本里程碑不加入云存储，第三方账号／中继与具体连接工具尚未批准。不能按个人机型缩窄开源兼容范围，也不因旅中优先删减规划／高级工程／回顾。

移动侧可自主验证平台适配；需要改变数据含义、共享契约或电脑配合时，先形成带版本的规格差异、需要电脑侧提供的接口和联合验收条件，交用户协调两会话，不能直接改电脑仓库或默认其会立即升级。契约仅导入已审阅的固定提交，升级后分别记录两端支持版本；不要把凭据加入业务同步或公开调试日志。设计快照、API矩阵是参考资料，不是移动功能已获用户验收的证明。

## P1原生事务与票据恢复复验

在Linux／WSL设置已有的 `ANDROID_HOME`、`JAVA_HOME`，将JDK 21的bin加入PATH。需要Python 3.9+、SDK Platform 36和Build Tools 35.0.0。执行 `python3 scripts/check-p1-android-recovery.py --build-only` 会在临时目录编译、临时签名并验证独立测试APK，CI也执行此入口。

按本文“本机隔离环境与模拟器接续”启动 `travelflow_p0_api35`，可加 `-read-only` 使用临时磁盘覆盖层，等系统启动完成后运行：

```sh
python3 scripts/check-p1-android-recovery.py --serial emulator-5580
```

脚本核对模拟器序列号、AVD名与API，拒绝覆盖同包名已有安装。每次仪器化调用重开同一场景的私有库，7次进程终止均须出现对应故障标记，另有一次SQLite页上限错误。预期原8个场景通过，接着显示 `Historical attachment, original receipt and intent conflict verified.`。随后运行 `lock-commit` 和 `lock-rollback` 两个双进程场景，每行应以 `one confirmed revision.` 结尾。脚本会核对独立PID、写锁未释放时的旧快照和待核实状态，以及调用方终止重启后恢复的原始命令、业务和回执。脚本在结束时卸载自己刚安装的测试包，临时数据库、签名和APK随之清理。只构建的CI与模拟器实测分别记录。[事务与票据](P1_LOCAL_DATA_DESIGN.md#25-android原生事务与历史票据恢复) · [写锁与调用方恢复](P1_LOCAL_DATA_DESIGN.md#26-写锁期间的回执查询与调用方恢复)

同一命令还运行 `file-open`、`file-partial`、`file-rename`、`file-dir-sync` 四项。预期各行输出对应的系统或注入错误，并以 `historical ticket preserved, revision 3 committed once.` 结尾。测试包只调整自建票据子目录的权限并在返回前还原，不需要root。回收前后与同键重试的逐项预期见[设计第27节](P1_LOCAL_DATA_DESIGN.md#27-新票据写入失败后的账目与文件恢复)。

随后进行备份恢复。脚本先在测试包内生成同一份含历史票据的备份，用Python验证其成员和摘要，再分别移除成员或修改字节，将故障样例送回测试包。无需提供文件或签名材料。预期七条拒绝结果后出现 `backup: restored revision 3, both tickets and all receipts/outbox rows; live revision 4 intact.`。验收包含从新进程读取恢复库和当前库，以及通过原生写入口重放原回执。[设计第29节](P1_LOCAL_DATA_DESIGN.md#29-同一份备份恢复账本与历史票据)

### D1 固定候选交换包的移动只读回执

从移动仓根目录用下面的命令复跑（Bash，桌面仓位置按本机调整）。只取桌面固定提交的代码和虚构样例到新临时目录；移动检查仅读取候选包文件。正常退出会打印实读清单摘要、四版引用及三份附件的长度和摘要。此命令用于维护者跨仓对照，移动构建无需桌面仓。

```bash
set -eo pipefail
d=$(mktemp -d)
git -C ../TravelFlow-AI archive 09b30b4649060944c5e17321a73ad15f75124f8f desktop | tar -x -C "$d"
(cd "$d" && python -m desktop.exchange export --source desktop/tests/fixtures/d1/fictional-trip.sqlite.gz --output bundle)
node scripts/check-p1-d1-exchange.mjs "$d/bundle"
```

## P1 桥接消费更正与回执恢复复验

隔离原型位于 `prototypes/p1-bridge-receipt/`（包名 `org.travelflow.p1bridge`，与 `org.travelflow.p0` 及 `org.travelflow.p1recovery` 隔离，复用固定 Capacitor 8.6.0 锁文件）。宿主校验无需 SDK 或模拟器：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm check:p1-bridge-command
```

构建隔离调试 APK（需设置 `ANDROID_HOME`、`JAVA_HOME`、`GRADLE_USER_HOME`，使用 JDK 21、SDK Platform 36 与 Build Tools 35.0.0）：

```sh
node scripts/check-p1-bridge-android.mjs --build-only
```

在按上文启动并确认就绪的隔离 API 35 模拟器 `travelflow_p0_api35`（可加 `-read-only`）上执行完整端到端验收：

```sh
node scripts/check-p1-bridge-android.mjs --serial emulator-5580 --cdp-port 19240
```

脚本核对显式序列号、AVD 名、API 35 与启动状态，拒绝覆盖已有 `org.travelflow.p1bridge`。随后通过 WebView CDP 真实触摸（`Input.dispatchTouchEvent`）从编译后的实际 TS 页面依次验证 `before-commit`（提交前杀进程）、`after-commit-drop-reply`（提交成功但应答前杀进程）、`lock-busy-commit` 与 `lock-busy-rollback`（独立 `:writer` 进程持有 SQLite 写锁时查询返回 `pending_busy` 并保留原操作 ID 与意图）、三组金额边界回归（拒绝 `842.9`、`1e3`、`10000000000` 且账本与待核实状态不变；贯通 `2147483647`、`2147483648`、`9999999999` 的保存、独立写进程、SQLite、确认、重放与冲突拒绝），以及第二阶段空账本新增消费（`create-before-commit`、`create-after-commit`、`create-conflict-amount`、`create-conflict-share`、`create-boundary-fields-scope`、`create-boundary-over-20`、`create-boundary-cap-2000`、`create-pending-ec10`、`create-pending-ec10-saved`、`create-pending-ec07`，读取固定 `docs/internal/fixtures/p1-desktop-expense-create.json`，验证提交前／后中断恢复、逐版完整业务字段快照在重放与冷重开后保持、恢复时同键异金额／仅共享票据许可不同保留待核实并报 `intent_conflict`、写入时意图与入账内容一致校验、当前可交换字段范围／写入前虚构身份／新旧操作键的目标旅行与分支作用域先于回执查询拒绝且零写入、`20→21` 与 `1999→2000` 冷重开后的页面笔数／总额／分页明细与逐版完整历史快照摘要、满额重放、EC10 付款日 `2026-11-23` 能力不匹配在手动查询回执与强停冷重开后仍保持 `blocked_unsupported_capability` 且不入账／不自动删日期、EC07 可交换 8635 分午餐在写锁忙／稳定缺失／提交后丢应答三处强停冷重开后页面准确区分 `本机待发送（未发送／未入账）` 与 `提交结果待核实（未确认）` 并按状态恢复确认、推进分支头后原请求与键重排请求重放回原版本、`intent_conflict`／`baseline_conflict`／`entity_exists`／四个非法金额拒绝、以及虚构身份或权限不符时零回执读取拒绝）。预期输出 `passed: true` 及各场景断前／断后／恢复计数与结果版本；结束后自动移除本轮 CDP 转发并卸载测试包，不触碰 `org.travelflow.p0`。

其中 `create-pending-ec10-saved` 从页面仅保存带日期的原输入，强停重开后首次从恢复入口发送，再检查能力拒绝能否跨手动查询和第二次冷启动保留。

从 `131b848` 保留应用数据原地覆盖安装升级的回归入口为：

```sh
node scripts/check-p1-bridge-upgrade.mjs --serial emulator-5580 --cdp-port 19240 --base-ref 131b848
```

脚本先从 `git archive 131b848` 与当前工作区分别构建新旧调试 APK，在隔离 API 35 模拟器上用旧包分别制造提交后应答丢失（`create-after-commit`）与提交前中断（`create-before-commit`）两类旧格式待核实记录，执行 `adb install -r -t` 原地覆盖安装新包，核对页面无 `undefined` 且规范化展示 `提交结果待核实（未确认）`，并通过实际触摸恢复完成唯一确认与最终账本计数，结束后清理测试包与端口转发。

从旅行账本离线记一笔（工作包 D 发送侧第一段，基于冻结契约 `expense-create-v0.1.0` 虚构起始基线 `fixture-r0`）的端到端验收命令为：

```sh
node scripts/check-p1-offline-entry-android.mjs --serial emulator-5580 --cdp-port 19241
```

脚本在隔离 API 35 模拟器上开启飞行模式（结束后恢复原值），从页面正常入口「记一笔」依次验证 8 类非法金额输入零写入、输入非固定午餐样例（`机场快线车票`、`42.80` 元、`transport`）并连点「保存消费」只记一次、强停冷重开后保留、继续记入第二笔 `86.35` 元午餐后二次强停重开，核对页面明细、整分总额（`12915` 分／`¥129.15`）、三版修订链、`已保存在本机 · 待同步` 状态（不误报桌面已确认），独立复算两条本地意图的规范化摘要，并验证此时仅首笔具有可导出的桌面命令，结束后清理转发与测试包。

同一入口另验 100／1000 个 Unicode 标量的标题与备注、超限草稿保留、U+FEFF、字段缺失、重复键、非法 Unicode 转义和非规范封装。对原键分别用 1234、1234.0 和 12.34e2 表示相同整分金额，复读同一版本和摘要；含非零小数分的近似值必须拒绝。真实触摸逐次核对目标及当次保存结果。

宿主跨端边界对照命令为 `pnpm check:p1-create-boundaries`，在临时 SQLite 上独立验证 1999→2000 与满额重放、写入前身份／新旧键目标作用域拒绝及忙锁查询语义，并输出桌面 `73bb8f4`、移动宿主与 Android 候选的差异清单；不依赖相邻电脑仓、SDK 或模拟器。

### 桌面新增消费候选的移动宿主复验

Linux／WSL、Node 22.16+，根目录运行 `pnpm check:p1-desktop-create`。输入为桌面提交 `5c457e61f5238825f4bfc12cceba3ca9f5e4413a` 的 `backend/tests/fixtures/p1_expense_create_candidate.json` 原字节，固定在本仓内部测试资料。脚本验证文件及两条规范化摘要，只创建并清理自己的临时 SQLite 库。输出两次独立尝试的实际结果版本、拒绝码和摘要，版本 ID 每次生成，按同一操作重放是否返回原 ID 断言。预期两个子进程分别在提交前和提交后被 SIGKILL。该入口不需要电脑仓、SDK、设备或个人账本。

集成版 Android 当前消费与历史快照共用同一读取路径，检查 12 个消费字段。共享票据许可 `allow_shared_receipts` 随原命令保存在回执意图中；仅改变这一项也应在重放／恢复时报告冲突。

### Android 离线账本与桌面隔离旅行投递

启动上文指定的只读 API 35 模拟器 `emulator-5580`，留空 CDP 端口 19241，设置 Android SDK、JDK 21 和 Gradle 环境。在移动仓根目录执行：

```sh
node scripts/check-p1-trip-handoff.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python ../TravelFlow-AI/backend/.venv/bin/python
```

两个路径分别用于读取固定提交 `aeb4a3e540f62a3d1b2d9e706995c4db05e4fe7a` 及使用具备桌面后端依赖的 Python。脚本将固定源码归档到临时目录，由 init-trip 创建虚构库与授权上下文。隔离 APK 仅打包旅行、分支、基线及测试设备身份；它使用正常「记一笔」页面，记录手机本次新增，未导入桌面历史账单。正式移动构建仍独立于桌面仓。

从手机 SQLite 的 raw_command_json 列读取 UTF-8 原字节，经标准输入调用桌面 CLI。故障退出后强停重开手机，从同一行取字节重投。确认使用匹配操作键、意图摘要、目标与结果版本的回执，原始命令、本机版本与桌面确认版本分别保留。末尾 JSON 包含原字节摘要、各端实读版本、实付与笔数。此入口使用隔离文件和子进程传递数据，全程未建立设备间网络连接。

### Android SQLite 接收桌面消费更正

沿用上一节的隔离 API 35、SDK 和 JDK 环境，在移动仓根目录执行：

```sh
node scripts/check-p1-trip-handoff.mjs --patch --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python ../TravelFlow-AI/backend/.venv/bin/python
```

该模式固定桌面 `cfc7a1cfafc02119aaa15242da9dd48458d059aa` 和移动旧版 `5d34b2d`。先用旧 APK 在虚构旅行记账并接收桌面确认，再覆盖安装当前 APK，按第二候选投递更正。脚本读取 SQLite 金额、分支头及回执，强停重开并比较重放结果。失败注入和同实体本地待发编辑样例仅写入此次新建的隔离应用库。末尾 JSON 记录版本、摘要和金额。设备配对及实际网络传输另验。

### 同一隔离旅行的消费往返

在上述 API 35 环境运行：

```sh
node scripts/check-p1-trip-handoff.mjs --roundtrip --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python ../TravelFlow-AI/backend/.venv/bin/python
```

脚本从移动 `f944d01` 构建 APK，通过桌面 `5ef28ac` 的实际消费 PUT 路由先原样保存再更正。从重新打开的桌面 SQLite 读取原字节，经本地桥交给 Android，首次回执在桥调用处丢弃。手机冷重开，重投及查询之后再读桌面队列。本模式验证原字节投递和回执读取；桌面队列状态按库中实值记录。

### 桌面通过 Android 查询回执确认待发更正

沿用上一节的隔离 API 35 环境，在移动仓根目录执行：

```sh
node scripts/check-p1-trip-handoff.mjs --roundtrip --confirm-outbound --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python ../TravelFlow-AI/backend/.venv/bin/python
```

此模式固定移动 APK `641fd85` 和桌面 `f5f8a98`。从 `prepare-outbound` 的输出文件取更正原文与独立查询，校验更正字节与 SQLite 原文一致。首次成功回包丢弃，手机强停重开，桌面另起进程读队列。随后只投递查询，把 Android 返回的完整响应经标准输入交给 `confirm-outbound`。每次确认后均以新进程运行 `outbound-status`，核对持久记录与手机版本，最后比较重复确认前后的桌面账本和手机库逻辑导出。

### Android 隔离桌面配对

在上述 API 35、SDK、JDK 环境中启动指定只读模拟器，留空调试端口 19242。选择模拟器能直接路由到的桌面 IPv4 地址。WSL 示例从本机 eth0 取当前地址：

```sh
node scripts/check-android-desktop-pairing.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python ../TravelFlow-AI/backend/.venv/bin/python \
  --bind "$(ip -4 -o addr show dev eth0 | awk '{split($4,a,"/");print a[1];exit}')"
```

脚本从桌面固定提交 `768043340f3bb681bd1904cc2b873e7632070982` 创建临时源码、证书与配对库，通过前台 `serve --open-pairing` 的 JSON 向手机提供地址、端口、证书指纹与一次性会话。手机端入口为「桌面配对（虚构旅行）」，依次粘贴前台 JSON、请求配对、核对双方六位码并确认，再读取旅行。自动化通过 CDP 操作该页面，旅行请求由 Android 原生 HTTPS 客户端直接发往显示地址。结束时停止前台服务、移除临时身份和测试 APK，并恢复模拟器原飞行模式。

### Android 经配对 HTTPS 发送离线消费

在上述隔离配对命令中加入 `--exchange`，其余参数相同。此模式使用桌面固定提交 `34c7808f45806d197158a43f4015609d292d354b`，由 `init-trip` 生成虚构旅行，并向桌面前台传入 `--trip-db`。配对后，桌面还需要用 `bind-exchange` 将配对设备绑定到该旅行、分支、数据集和业务设备身份。

在手机的「记一笔」页面离线保存消费，恢复连接后点该笔的「发送到桌面」。原生客户端从 SQLite 读取原命令字节，通过固定证书 HTTPS 投递。若未收到回包，冷重开后可点「查询桌面回执」恢复确认。已确认记录可用「重投原文」验证幂等。自动化使用桌面本地控制面模拟提交后丢回包，从两端库核对版本及笔数，并在撤销后分别尝试写入和查询。

### 配对 HTTPS 单笔消费往返

沿用 API 35 隔离模拟器及桌面配对环境。在移动仓根目录执行：

```sh
node scripts/check-android-desktop-pairing.mjs --roundtrip --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python ../TravelFlow-AI/backend/.venv/bin/python \
  --bind "$(ip -4 -o addr show dev eth0 | awk '{split($4,a,"/");print a[1];exit}')"
```

桌面固定 `fbb4dfc86aef7bcc71446cfd8a3b86d6d67b2f94`。脚本经 HTTPS 同步手机的离线消费，再从桌面正常消费 PUT 入口修改金额。手机点「领取桌面更正」后，接收事务先完成，交回回执由单独按钮触发。中断后可重领，客户端按同一操作读回 SQLite 原回执。脚本核对两次领取的原文字节摘要、桌面服务进程重启后的待发及确认记录，并复核重复交回后两端账本和原分叉。

### Windows 原生前台服务与 API 35 往返

从 WSL 启动上节的隔离模拟器。下例通过 Windows 原生 PowerShell 读取 WLAN 的当前 IPv4 地址；`WIN_PY` 指向 Windows 侧已安装桌面后端依赖的 Python 3.13 环境，从 WSL 使用其挂载路径：

```sh
PS_EXE=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
WIN_IP=$("$PS_EXE" -NoProfile -Command '(Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias WLAN).IPAddress' | tr -d '\r')
node scripts/check-android-desktop-pairing.mjs --windows --roundtrip --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP"
```

该模式固定桌面 `fcd696d055641193ab63d2164512ab2ad759a5fd`，在 Windows 用户临时目录创建隔离源码、配对状态和旅行业务库，使用 Windows Python 执行前台服务、控制命令和 `edit-expense`。以 Windows TCP 监听器的所属 PID 核对进程重启；复用原绑定地址、端口和证书，不开放新配对会话。测试结束后停止本次服务并删除隔离目录。

### 正常记账页的前台自动同步

沿用上节的 Windows Python、WLAN 和 API 35 隔离环境。在移动仓根目录运行，每次 Android 验收都会创建独立的旅行和配对凭据。

```sh
node scripts/check-foreground-sync.mjs
node scripts/check-android-desktop-pairing.mjs --windows --roundtrip --auto \
  --serial emulator-5580 --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP"
node scripts/check-android-desktop-pairing.mjs --windows --roundtrip --auto --conflict \
  --serial emulator-5580 --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP"
```

正常页面从 SQLite 的待发记录恢复。先独立查回执，桌面明确返回稳定缺失时才发送保存的原文。前台轮询领取桌面更正，本机事务保存后从 SQLite 读取回执并交回桌面。初次配对后可等待旅行授权，冲突或撤销会暂停该配对的自动同步。手动逐步投递与重放的旧验收使用单独的测试构建。

### 同一旅行连续新增两笔

沿用上节的隔离模拟器、Windows 原生前台和已配对 HTTPS 环境。两种模式分别在首笔确认后保存第二笔、离线保存两笔后恢复网络，都在第二笔桌面提交后中断回包并强停手机。`batch` 还通过正常桌面编辑制造真实的分支冲突。

```sh
check_two() {
  node scripts/check-android-desktop-pairing.mjs --windows --roundtrip --auto --two "$1" \
    --serial emulator-5580 --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP"
}
check_two sequential && check_two batch
node scripts/check-p1-trip-handoff.mjs --upgrade-pending --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python ../TravelFlow-AI/backend/.venv/bin/python
```

最后一条命令使用 WSL 桌面 CLI 和 API 35，分别构建 `e9d303e` 和当前 APK，并在保留应用数据的情况下升级。检查本地意图请读 `inspect().outbox`；跨端导出使用 `exportOutboxCommands().items`，其中只含已有确定桌面基线、已保存原文和摘要的待发命令。

### 未预置旅行的 APK 对接 Windows 管理页

当前通用 APK 使用支持授权范围查询的桌面固定提交 `ef4fddbcca1d6fc6aee6c4e1449c6a265238aeb4`。Windows 测试 Python 环境需有桌面后端依赖及 Playwright（实测 1.65.2），使用已安装的 Microsoft Edge。沿用上文的隔离 API 35 模拟器、`WIN_PY` 和当前 WLAN 地址 `WIN_IP`。先在仓外目录生成一次通用 APK，省略旅行参数。已有该版本通用 APK 时直接运行最后一条命令。

```sh
project="$(mktemp -d)/project"
node scripts/prepare-p1-bridge-receipt.mjs --output "$project"
(cd "$project/android" && ./gradlew :app:assembleDebug)
node scripts/check-android-manager-pairing.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP" \
  --apk "$project/android/app/build/outputs/apk/debug/app-debug.apk"
```

脚本检查 APK 中的旅行种子为空或缺失，经真实 Windows 管理页复制的配对资料和 Android 正常界面完成绑定。它只安装一次，记录 APK 摘要。管理器重开后，脚本用同一安装与原配对凭据新增一笔来验证重连。异旅行负例仅修改配对资料中的旅行 ID，并在有待发和无待发两种状态下从手机界面提交。脚本结束后卸载隔离测试应用、恢复网络并清理临时桌面实例。

### 同一手机与同一桌面重配

在上节命令末尾追加 `--repair`，复用同一份通用 APK 和 Windows 隔离管理页。该模式在隔离服务成功领取凭据后断开一次 HTTP 回包，并在手机隔离库注入一次绑定保存失败，用于验证冷启动恢复。复跑需保持同一安装的数据和 Keystore，脚本结束时统一清理。

### 授权读取已有消费

用上一节的 Windows 管理页和 API 35 命令，分别追加 `--snapshot`、`--snapshot-upgrade`。两次使用同一份无旅行种子的当前 APK。升级场景还从移动提交 `3948ac34bc649d3d8236c55127f168fd4fdab2a9` 生成旧 APK，须保留同一调试签名以便覆盖安装。两个模式均使用上节固定的桌面提交和隔离旅行。消费快照候选的来源提交为 `bd3749e2f4a4ddcca867d6631a086afd74f40d73`。

候选包位于 `vendor/contracts/expense-snapshot-candidate`。在移动仓运行 `pnpm check:contracts` 即可离线核对文件集合和 SHA-256。需要复核导入来源时，可在两个仓库之外的临时目录展开固定 Git 对象，再逐文件比较：

```sh
snapshot_tmp=$(mktemp -d)
git -C ../TravelFlow-AI archive bd3749e2f4a4ddcca867d6631a086afd74f40d73 contracts/expense-snapshot-candidate | tar -x -C "$snapshot_tmp"
diff -r "$snapshot_tmp/contracts/expense-snapshot-candidate" vendor/contracts/expense-snapshot-candidate
```

金额展示的宿主检查为 `node scripts/check-expense-snapshot-display.mjs`。要在隔离 API 35 上单独核对原生摘要、错配回滚与待发原文，使用同一次构建的生成工程执行 `python3 scripts/check-p1-snapshot-native.py --serial emulator-5580 --project "$project"`。

### 按天行程离线读取

`pnpm check:contracts` 从移动仓快照校验桌面提交 `b25f00ebf3fa868ba59ebf210d04f8731521fe1c` 的候选清单、文件集合和五组规范化摘要。在已构建的工程上运行 `python3 scripts/check-p1-snapshot-native.py --serial emulator-5580 --project "$project"`，可通过 APK 中的实际原生实现逐项检查 IS01–IS07。

使用上述 Windows 管理页与 API 35 的运行环境，以同一份无旅行种子的 APK 执行端到端验收：

```sh
node scripts/check-android-manager-pairing.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP" \
  --apk "$project/android/app/build/outputs/apk/debug/app-debug.apk" --itinerary
```

同版本旅行改名复用上述 `--itinerary` 命令。原生检查另覆盖改名回放、同版本变更分支名称和调整活动顺序，拒绝时核对 SQLite 快照正文的原始字节。

### 重连时核对桌面授权

沿用上述 Windows 隔离管理页、通用 APK 和 API 35 模拟器，将模式参数换为 `--scope`。移动 `e2f5405` 的此项验收固定桌面 `ef4fddbcca1d6fc6aee6c4e1449c6a265238aeb4`。当前脚本使用下节的新版桌面，在测试目录中准备第二趟旅行。请求观察器只记录交换路径和 HTTP 状态。通过桌面管理页切换选择、显式改绑、恢复和撤销，用隔离控制面设置单项写入或回执查询权限。

`pnpm check:contracts` 会核验移动仓的范围候选包和五组摘要。`python3 scripts/check-p1-snapshot-native.py --serial emulator-5580 --project "$project"` 使用生成 APK 的实际原生解析器和 SQLite 存储，覆盖范围、权限类型、原文投递标记和旧版迁移。

### 核对授权版本与改绑后的旧请求

移动宿主运行 `pnpm check:contracts` 核对 `exchange-scope-candidate.2` 的文件集合、清单与五个规范化样例。上节的原生检查使用同一 APK 验证新版范围响应，并检查旧版响应、修改版本后仍沿用旧摘要、非法版本和本机绑定错配的拒绝结果。

使用 Windows 原生 Python、模拟器可达的 Windows 地址及无预置旅行的 APK 复跑。脚本从桌面固定提交 `d6bd4afc43cde2e77bb61d256ef83bdc4b65424b` 准备隔离库。

```sh
node scripts/check-android-manager-pairing.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP" \
  --apk "$project/android/app/build/outputs/apk/debug/app-debug.apk" --grant-version
```

### 首次配对到非主分支

沿用上节的 Windows 原生 Python、网卡地址、桌面固定提交和未预置旅行的 APK。独立安装时手机先保存待授权凭据，桌面根据手机显示的业务来源 ID 授权。资料中的五个旅行字段保持原格式。分支名称来自通过摘要和身份核对的授权响应。

```sh
node scripts/check-android-manager-pairing.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP" \
  --apk "$project/android/app/build/outputs/apk/debug/app-debug.apk" --first-fork
```

去掉 `--first-fork` 可用同一 APK 独立复跑默认旅行首配、管理器重开和异目标拒绝。非主分支模式使用第二趟虚构旅行的两条分支，核对领取后冷启动、误授主分支、授权纠正、离线消费原文及两条非目标分支的头版本、笔数和实付。

同一分支的领取后存储故障可用上节命令复跑，将 `--first-fork` 分别替换为 `--claim-save retry` 和 `--claim-save restart`。桌面夹具在领取已提交时暂缓返回；脚本将隔离 APK 的 `no_backup` 目录临时设为只读，再放行响应，使 Android 首次保存已领取凭据失败。脚本恢复原目录权限，分别通过正常页面重试保存或强停后重开。桌面日志只记录路径和状态码。

### Windows 旅行页面更正手机新增的消费

使用移动 `6e46434` 已验 APK（SHA-256 `4ea9c27ef1395486765e07d21dd0f54b43690d3ec367226693bd28bb18c95230`）。将桌面 `87ef3a5dd716e69d369fe08bbbadbdec3931335f` 导出到 Windows 盘上的独立目录；下例中 `WIN_PROJECT`、`WIN_PY` 均为 WSL 可访问的路径。先在该目录用 Windows 原生 Python、uv、Node 和 pnpm 准备桌面应用，再运行联验。

```sh
git -C ../TravelFlow-AI archive 87ef3a5dd716e69d369fe08bbbadbdec3931335f | tar -x -C "$WIN_PROJECT"
(cd "$WIN_PROJECT" && "$WIN_PY" -X utf8 -m desktop prepare)
node scripts/check-android-manager-pairing.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP" \
  --apk "$EXISTING_APK" --travel-page "$WIN_PROJECT"
```

脚本核对 APK 摘要及桌面源码，然后用独立管理目录建立两趟虚构旅行。更正金额通过 Edge 中的管理页直达链接和旅行页面的“保存更正”完成。更正前手机断网，用于读取桌面尚未投递的队列行。重开时重新启动管理器、同步服务和旅行应用，再从旅行页读金额，从隔离 SQLite 读回执和队列。

### Windows 普通应用原库与 Android 往返

沿用上节的 Windows 环境和现有 APK。将 `WIN_PROJECT` 指向 Windows 盘上新的空目录。脚本使用独立管理配置和两份临时虚构库。

```sh
git -C ../TravelFlow-AI archive 0c9ccac6f5984c07e99b2b8c54dae8dedfcbeba3 | tar -x -C "$WIN_PROJECT"
(cd "$WIN_PROJECT" && "$WIN_PY" -X utf8 -m desktop prepare)
node scripts/check-android-manager-pairing.mjs --serial emulator-5580 \
  --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP" \
  --apk "$EXISTING_APK" --source-page "$WIN_PROJECT"
```

脚本从管理页预览普通应用正在使用的原库并启用非主分支同步。手机记账后，桌面旅行页更正金额；两端重开后核对手机、旅行页、管理页与 SQLite。最后通过管理页切回隔离库，从同一台手机发起范围查询，比较切源前后原库及隔离库的实读记录。

### 新增消费祖先追加候选评审

在移动仓用仓库锁定依赖运行。摘要检查包含固定文件集合、规范化字节、长标识符和 V15 输入边界。其余检查复验移动现有的回执查询、写锁、中断恢复及前台重试。

```sh
node scripts/check-contracts.mjs
node scripts/check-p1-expense-create-v020-candidate.mjs
node scripts/check-p1-store.mjs
node scripts/check-p1-create-boundaries.mjs
node scripts/check-p1-desktop-expense-create.mjs
node scripts/check-foreground-sync.mjs
```

桌面侧独立归档复跑，使用 Python 3.11 或以上。命令在临时目录运行参考执行器及单测，使用虚构 SQLite 库。

```sh
review_dir=$(mktemp -d)
git -C ../TravelFlow-AI archive 0e68f27923fd4b522f1c96d49b06f3d7a8681eb8 desktop contracts | tar -xf - -C "$review_dir"
(cd "$review_dir" &&
  python3 -m desktop.expense_create_v020_candidate --contract-bundle contracts/expense-create-v0.2.0-candidate.1 &&
  python3 -m unittest desktop.tests.test_expense_create_v020_candidate -v)
```

### 消费祖先追加候选二的 Windows 与 Android 联验

沿用上文 Windows 原生 Python、Edge、API 35 模拟器与 WLAN 地址的配置。将 `WIN_PROJECT` 指向 Windows 盘上的新空目录。移动侧首次可省略 `--apk`，由脚本构建未预置旅行的 APK。连续复跑时通过 `--apk "$APK"` 使用同一次构建。

```sh
git -C ../TravelFlow-AI archive be650a4b65cd125fcfbf0be943ff3172c81204a0 | tar -x -C "$WIN_PROJECT"
(cd "$WIN_PROJECT" && "$WIN_PY" -X utf8 -m desktop prepare)
node scripts/check-contracts.mjs
node scripts/check-p1-expense-create-v020-candidate.mjs
for scenario in ordered disabled blocked; do
  node scripts/check-android-manager-pairing.mjs --serial emulator-5580 \
    --desktop-repo ../TravelFlow-AI --desktop-python "$WIN_PY" --bind "$WIN_IP" \
    --apk "$APK" --create-v020 "$WIN_PROJECT" --create-scenario "$scenario"
done
```

每个场景使用独立、未授权快照的临时虚构原库。测试观察器只为测试进程加入桌面已提供的候选开关，记录版本头、操作 ID 和原文字节摘要，并在指定操作的提交前或提交后中断回包。账本新增和更正通过手机正常记账入口和桌面旅行页完成。三个场景分别检查保序往返、关闭能力时仅查询旧版回执、无法保序时保留两侧待发。输出为各场景的账本、版本、持久回执及队列实读汇总。
