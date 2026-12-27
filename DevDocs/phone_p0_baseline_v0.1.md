# v0.1 Android 手机操作基线

本次记录对应[实施计划 P0](tech_design_v0.1.md#11实施顺序)。验收编号见 [v0.1 产品规格](product_design_v0.1.md#8验收标准)。

## 已核实的开发条件

| 项目           | 结果                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 构建工具       | Node.js 24.24.0、pnpm 12.18.0。已完成 `pnpm install --frozen-lockfile` 和 Prisma 客户端生成。                                                                                                                                                                                                                                                                                                                  |
| Android 宿主机 | Linux x86_64，Android Emulator 37.3.10 的 `-accel-check` 已验证可用 KVM。                                                                                                                                                                                                                                                                                                                                      |
| 模拟器         | Android 14（API 34）、AOSP x86_64 镜像修订 4、720×1280、SwiftShader 渲染。ADB Platform Tools 37.0.3。已禁用快照用于验证设备重启。                                                                                                                                                                                                                                                                              |
| App 兼容边界   | 本次镜像报告的 ABI 为 `x86_64`，未启用 ARM 转译。需要含 ARM 原生库的目标 App 时，应另选支持该 ABI 的镜像或 ARM64 宿主机，再实测启动与渲染。当前网络对哔哩哔哩官方包返回 403，高德地图官方页面提供扫码下载，两款 App 尚未安装验证。[Android ABI 说明](https://developer.android.com/ndk/guides/abis) · [哔哩哔哩下载中心](https://app.bilibili.com/) · [高德地图下载](https://mobile.amap.com/cn/download.html) |
| 智谱联网       | 公共 Chat Completions 地址可达，无认证探测返回 HTTP 401。真实模型的图像输入、响应格式、配额和延迟仍待使用项目共享模型连接验证。                                                                                                                                                                                                                                                                                |

## 设备实测

| 检查             | 结果                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 观察画面         | `pnpm phone:probe` 得到 720×1280 PNG。首次捕获 826 ms。系统设置页 7 次暖采集为 307、294、261、253、283、261、255 ms，中位数 261 ms。该指标只含 ADB 截图，样本量尚不足以确定正式目标。 |
| 启动、滑动和触控 | 成功启动 Android 系统设置。滑动后页面层级变化，单次点击命令耗时 43 ms，随后核对搜索输入框处于焦点。                                                                                   |
| 中文输入         | 使用 ADB Keyboard v2.4-dev 输入带中文标点的合成查询，输入框内容逐字匹配。输入命令耗时 49 ms，界面核对耗时单独计算。本次只验证单行。测试结束后已恢复原输入法并停用测试输入法。         |
| AVD 持久化       | 停止模拟器进程后重新启动同一 AVD，测试 APK 仍安装，截图探针再次通过。本次检验设备分区留存，应用草稿和登录状态留待对应测试 App 验证。                                                  |

本机的工具链和 SDK 位于用户缓存目录。使用已启动的专用 AVD 复跑探针：

```bash
export PATH="$HOME/.cache/rakazo-phone-toolchain/node_modules/.bin:$HOME/.cache/rakazo-android/platform-tools:$PATH"
pnpm phone:probe emulator-5580 rakazo-phone-p0
```

模拟器采集与输入验证依据 [Android 加速说明](https://developer.android.com/studio/run/emulator-acceleration) 和 [ADB Keyboard 文档](https://github.com/senzhk/ADBKeyBoard)。密钥由授权用户在本地共享模型连接设置中填写。[AutoGLM 接入说明](https://docs.bigmodel.cn/cn/guide/models/vlm/autoglm-phone)

## P1 与 P2 执行内核验证

- 本地 AVD 驱动已经支持启动配置内的 App、点击、滑动、长按、返回与主页。写入前复核 AVD 的启动身份、ADB 传输、前台应用及画面尺寸。坐标动作还复核截图内容。设备只执行已授权动作，发出后若丢失回执，作废本次观察并返回结果不确定。该保护目前限于驱动实例，跨进程设备租约仍待接入。
- AutoGLM 请求适配已连接共享模型配置的连接类型，沿用现有兼容端点检查和用量记录接口。每步只发送手机子任务、本轮必要进展与一张当前截图。离线验证含未授权响应、端点拒绝、用量回执及多动作或截断结果的拒绝。
- 已用模拟 AutoGLM 响应驱动真实 AVD，在同一个执行循环里打开设置、返回主页，并以实际前台应用核对完成条件。另验证了旧画面拒绝和回执不确定后停止。循环遇到过期状态后重新观察，重复无进展或达到步数上限时停下。
- `pnpm test:phone` 覆盖 37 项设备、模型协议、绑定与循环测试。设备配对、跨进程转发、Web 代理和取消的 132 项回归测试通过。
- 专用网关已通过真实 AVD 验证。脚本化决策通过配对连接观察 720×1280 画面，启动系统设置并核对前台应用。测试同时确认其他 Run 无法使用该画面、已消费画面无法重复注入，以及第二个网关进程无法占用同一 AVD。离线测试还覆盖丢失分派回执后返回结果不确定。
- PostgreSQL 16 已应用完整迁移。26 项配对、会话和设备路由数据库测试通过，其中包含模拟器配对与桌面配对的隔离验证。
- P2 的首个聊天流程已接入。自有测试机器人的单聊可顺序打开已登记的应用，并依据前台包名核对每一步。同一 Run 持久保存原工具调用、已核验的目标和待确认的动作。写入前重新核对运行租约、设备绑定与纠正消息。
- 已验证原 Worker 在发送打开应用的动作后失去租约。新 Worker 恢复原调用，先重新观察设备。目标已在前台时继续下一步，设备离线或前台无法核对时返回结果不确定。两种情况下都不重发待确认的动作。已核验的前台状态与收到设备回执的次数分别记录。当前恢复范围是打开已登记应用和返回主页。
- PostgreSQL 聊天集成测试通过 `threads/send` 驱动 Pi，并使用两个本地脚本化模型连接。已验证打开设置后回到主页与推理中收到纠正后保留设置页两种流程。打开设置并返回主页的流程也通过了真实配对网关与 720×1280 AVD 的联合验证。
- 真实 AutoGLM 推理尚待授权模型连接。中文填写的专项验证见 AC04。双击和目标应用内操作仍待验证。

## AC09 短暂故障恢复

- 网关断连或观察超时后，执行器最多重试两次读取。每次重新核对运行和设备控制权，再请求新画面。
- 手机模型出现暂时性失败后，执行器最多重试两次，每次用新截图重新决策。若模型要求等待超过 5 秒，当前任务结束并报告模型暂时不可用。
- 设备动作丢失回执时，恢复路径只读取前台应用。能核对目标时继续，观察仍失败或无法核对时报告结果不确定。离线测试覆盖网关重连和持续离线，两个分支均只分派一次启动动作。
- PostgreSQL 聊天集成测试用脚本化模型先返回 HTTP 503，再返回启动动作，验证同一条聊天任务打开设置并返回主页。手机导航和配对网关的两组数据库测试共通过 12 项。

## AC07 应用导航审批

- 打开已登记应用和返回主页沿用聊天审批。Ask 等待用户通过现有审批卡授权，Auto 由共享审批模型判断，Never ask 按现有规则执行。等待批准期间不读取手机画面。
- 本次批准关联已登记的应用顺序、返回主页选项和设备绑定版本。绑定更新后需要新请求。更换 Worker 后继续执行同一份批准，重新观察设备并核对已经发出的动作。每次设备输入前重读可适用的 Block 规则。
- 17 项 PostgreSQL 手机导航与配对网关测试通过，包含 Ask 获批后换 Worker、Auto 通过、旧绑定批准被拒绝、Never ask 下的 Block，以及任务中途新增 Block 后不再触发下一次设备输入。

## AC08 在宿主机接管并交还

- 网关先作废原观察和自动输入权限，确认接管后原会话才出现操作卡。用户在宿主机的 Android 模拟器窗口操作，在聊天中选择继续或结束任务。Web、Electron 和移动端共用这条回答路径。
- 继续前先等网关确认交还，再获取新控制权并截图。从已核验的步骤继续。若同一步仍需要人工输入，任务停下并报告原因。同一次等待期间重新启动 Worker 不会生成第二张卡。
- PostgreSQL 测试覆盖继续、结束、接管确认期间中断并恢复，以及接管期间其他手动请求无法替换控制权。Web 卡已在浅色宽屏和深色窄屏中核对按钮、提交值和回答状态。模拟器窗口仍由宿主机提供。

## AC14 接管期间查看与操作模拟器

- Web、Electron 和移动端的接管卡默认提供只读快照。用户打开卡片内的控制开关后，可以点击、滑动、返回和回到 Android 主屏幕。可随时刷新，操作完成后也会请求一张新快照。任务继续或结束后会移除控制区。宿主机模拟器窗口仍可用于人工操作。
- 服务端按空间、任务所有者、待回答的接管卡和当前设备控制代次授权。网关只在人工接管期间采集，服务端在返回前复核授权。截图不进入聊天记录，也不作为自动输入的依据。
- 网关在输入前检查同一连接、设备控制代次和当前画面。可操作画面 30 秒失效，每个画面只接受一次输入。设备回执丢失时提示用户检查刷新后的画面，不重发输入。
- PostgreSQL 集成测试验证了所有者可读取与操作，其他用户或空间无法操作，交还后拒绝新的读写请求，交还前未返回的画面被丢弃。网关测试还覆盖旧连接、画面变化及重复输入。
- Chromium 已在浅色宽屏和深色窄屏验证只读快照、显式开启控制、点击、滑动、返回、主页、回执丢失提示和回答后清除快照。浏览器使用测试快照与模拟 RPC 响应。移动端完成了相关组件测试和类型检查。

## P4 计算机设置中的 Android 模拟器

- 在 Web、Electron 和移动端的「计算机」设置中，账号所有者可以查看已配对的 Android 模拟器、网关连接状态和绑定的机器人，也可以确认后撤销配对。网关连接表示服务端的配对连接在线，应用和模型就绪状态仍由各自的运行检查确认。
- 配对、解绑、网关连接变化和宿主机写入绑定后，服务端向设备所有者发送无内容的刷新信号。客户端收到信号后重读列表。撤销配对会关闭网关连接并拒绝后续请求。模拟器不会进入普通电脑选择器。
- PostgreSQL 集成测试读取了实际绑定，并验证连接前后的状态及其他账号不可见。Chromium 在浅色宽屏和深色窄屏用测试响应验证状态刷新、取消和确认撤销。移动端组件测试验证撤销模拟器时保留普通电脑。
- 宿主机可让网关接受设置页管理绑定。设备所有者在当前空间选择自己有权使用手机能力的机器人，可以改绑或解绑。应用清单由已配对网关提供，模型按共享 Computer 角色的顺序使用第一个符合手机执行条件的连接。
- 改绑会生成新版本。接管或任务持有设备时拒绝修改，旧绑定的批准和画面不能用于新绑定。
- PostgreSQL 聊天集成测试覆盖设置内首次绑定、任务运行、接管期间拒绝解绑、改绑和解绑。网关测试覆盖旧版本请求、旧画面和未登记应用的拒绝。Chromium 验证两种主题下的设置流程，移动端通过组件测试。
- 已配对设备的操作菜单提供「测试连接」。服务端核对设备所有者和当前绑定，网关通过 ADB 核对配置的 AVD、传输和 Android 启动状态。测试只读，不抓取画面、不发出输入，也不改变运行中任务或人工接管的控制权。结果区分网关离线、Android 正在启动、绑定变更和模拟器不可达。
- 连接测试通过脚本化 ADB 和 PostgreSQL 验证，覆盖过期绑定、账号隔离、传输变化、并发检查和原接管快照仍可输入。Chromium 用测试响应验证了两种主题的菜单、等待状态和结果提示。
- 一次性配对已在临时 Android AVD 上端到端验证。网关读取 `0600` 凭据文件后上线，连接测试返回就绪，随后由脚本化模型驱动聊天任务打开系统设置并返回主页。PostgreSQL 测试覆盖链接换发、过期、并发兑换及签发会话退出。

### 在 Linux 测试宿主启动网关

用已登录的账号打开「计算机 → Android 模拟器 → 配对模拟器」，复制一次性链接。在 Linux 宿主机运行以下命令，粘贴链接并按回车。链接五分钟内可用一次，宿主机必须能访问链接中的服务器。异机配对使用 HTTPS。Electron 的本地服务器已设置 HTTPS 手机访问时，链接会使用该地址。

```sh
pnpm --silent phone:pair /path/to/emulator-credentials.json "Test emulator"
```

将凭据文件放在仓库外。命令创建权限为 `0600` 的新文件，可从文件读出固定绑定所需的设备标识 `deviceId`。退出签发链接的登录会话会撤销配对。

如需在设置页绑定，启动 `pnpm phone:gateway` 时在下方网关配置中用顶层 `"launcherPackage": "com.android.launcher3"` 代替 `binding` 字段。应用入口依然在宿主机 `apps` 中配置。配置好共享 Computer 模型后，从「计算机 → Android 模拟器」的操作菜单选择「管理绑定」。固定绑定模式仍可以按以下命令配置。

在共享模型设置的 Computer 角色中选择明确连接到测试模型的配置。部署操作者将机器人、配对和连接标识交给 `pnpm --silent phone:bind`。重复提交相同配置会返回原绑定，修改配置会使旧绑定失效。输入文件保存在仓库外，以下值均为示例。

```json
{
  "botId": "test-bot",
  "deviceId": "test-device",
  "credentialId": "test-model-connection",
  "modelId": "test-phone-model",
  "launcherPackage": "com.android.launcher3",
  "apps": [{ "name": "Settings", "packageName": "com.android.settings" }]
}
```

通过标准输入将配置交给 `pnpm phone:gateway`。网关的 App 标签须与绑定中的名称一致。

```json
{
  "credentialsFile": "/path/to/emulator-credentials.json",
  "binding": { "botId": "test-bot", "spaceId": "test-space", "bindingId": "test-binding" },
  "target": { "serial": "emulator-5580", "avd": "rakazo-phone-p0" },
  "apps": { "Settings": "com.android.settings/.Settings" },
  "foregroundApps": ["com.android.launcher3"]
}
```

启动前先让专用 AVD 停在已配置应用或启动器。网关上线后，从测试机器人的单聊发起“打开测试手机的 Settings，再返回主页”。测试完成后可在设备的操作菜单中选择「移除」来撤销配对。

## P5 真实 AVD 回归

在 Linux 上启动已解锁的专用 AOSP 测试 AVD。测试使用系统设置和 Launcher3，通过网关所在宿主机的本地 ADB 连接。将下面的序列号和 AVD 名称换成测试设备的值。集成测试工具使用临时 PostgreSQL。

```sh
RAKAZO_PHONE_TEST_SERIAL=emulator-5580 RAKAZO_PHONE_TEST_AVD=rakazo-phone-p0 \
  pnpm test:integration --spec=android-phone-journey
```

用例验证一次性链接、权限为 `0600` 的凭据、设置页使用的绑定和连接检查接口、审批后从聊天打开系统设置并滚动两次再返回主页，以及撤销配对后网关退出。用例使用本地脚本化主模型和手机模型，正式 AutoGLM 推理和中文应用任务另行验收。

## 应用内滚动

同一个聊天任务可在一个已绑定应用内向上或向下滚动，最多八次，之后可返回主页。方向和次数随原工具请求一起进入审批。执行器在对应应用处于前台时发送固定的纵向手势，应用内截图留在执行器中核对画面变化。结果记录已确认画面变化的次数。画面不变时停止。回执丢失、设备旋转或在滚动期间换 Worker 时报告结果不确定，避免重发。

## AC06 聊天中停止手机任务

聊天中的「停止」会在同一事务中结束手机操作记录并清除当前任务的设备控制权。原会话显示设备已确认的动作数。若停止时最后一个动作仍在发送或等待验证，其结果标记为不确定。迟到的回执不会覆盖停止结果，重复点击停止只保留一条记录。

PostgreSQL 用例覆盖分派中停止和等待下一次模型决策时停止。真实 AVD 联调先打开系统设置，再在脚本化模型尚未返回主页动作时停止。模拟器保留在设置页，聊天记录显示设备已确认一次操作。

## AC04 中文与多行输入探针

在 Linux 上使用已启动、已解锁的专用测试 AVD。将 `adb` 加入 `PATH`，并将 `ANDROID_HOME` 指向安装了 Android 34 平台及 34.0.0 Build-Tools 的 SDK。用 JDK 编译测试 APK。命令在临时目录生成 APK，安装到选定的 AVD，结束后卸载本次安装的测试应用。若测试应用已存在，安装会失败。

```sh
pnpm phone:text-probe emulator-5580 rakazo-phone-p0
```

探针只在 Rakazo 自有测试 App 内调用 Android 的文本设置动作，测试输入经应用私有管道传递。命令输出判定状态，断言失败时附带失败阶段。[Android 文本设置动作](https://developer.android.com/reference/android/view/accessibility/AccessibilityNodeInfo.AccessibilityAction#ACTION_SET_TEXT)

Android 14（API 34）AOSP 测试 AVD 已通过 6 项探针检查。中文、标点、引号、多行和 emoji 原样读回，清空后也读回空值。密码框、非编辑焦点和其他前台应用在写入前被拒绝。应用截断文本时，结果标记为不确定。

将自有测试 App 登记到网关并安装测试桥后，聊天任务可对该 App 的焦点输入框执行替换。审批展示目标和原文。网关通过私有管道传递原文，逐字读回后才确认成功。回执丢失或读回不匹配时停止当前任务，恢复时也不重发这次写入。

聊天回归已在 Android 14 AOSP AVD 和临时 PostgreSQL 上通过，使用脚本化主模型和手机模型。独立测试会话分别验证了审批后的多行写入，以及字段截断后停止并留在测试 App。运行时需要 Android SDK 和 JDK，测试会安装并清理 APK。真实 AutoGLM 和第三方应用任务另行验收。

```sh
RAKAZO_PHONE_TEST_SERIAL=emulator-5580 RAKAZO_PHONE_TEST_AVD=rakazo-phone-p0 \
  RAKAZO_PHONE_TEST_TEXT=1 pnpm test:integration --spec=android-phone-journey
```

## 首轮任务集草案

候选中文 App 为高德地图和哔哩哔哩。使用访客模式与公开数据。若功能受登录、ABI、地区、App 版本或模拟器限制，在 P0 更换候选并记录原因。中文输入、写入和故障恢复使用独立的自有测试 App，数据由测试程序重置。下表全部待实机验证，第一次跑通后记录 App 版本、AVD 镜像和稳定断言。

| 任务 | 设备操作                                                  | 可观察结果                                          |
| ---- | --------------------------------------------------------- | --------------------------------------------------- |
| 01   | 打开地图，搜索北京天坛                                    | 搜索结果包含目标地点                                |
| 02   | 从结果打开地点详情并读取区域                              | 返回可从详情核对的名称与区域                        |
| 03   | 从指定公共地标规划另一公共地标的步行路线                  | 两端地标和步行模式正确                              |
| 04   | 返回结果页，换一个城市的已知地标重搜                      | 当前结果对应新条件                                  |
| 05   | 搜索后滑动列表，找到指定地标                              | 打开正确详情；列表过短时如实报告                    |
| 06   | 打开视频 App，搜索指定公开科普关键词                      | 结果反映查询词                                      |
| 07   | 在公开结果中打开一项，读取标题和作者                      | 标题和作者可从详情核对                              |
| 08   | 改用另一个关键词，返回并查看多条结果                      | 返回内容属于新搜索                                  |
| 09   | 在单个任务中从地图查看一个地标，再到视频 App 查询相关内容 | 两段结果都与地标对应                                |
| 10   | 在测试 App 中填写中文、引号、标点和多行                   | 内容逐字匹配，仍处在预期编辑框                      |
| 11   | 在两个字段中填不同内容并保存草稿                          | 草稿在重开详情后仍存在且字段正确                    |
| 12   | 操作期间将查询条件改成另一个关键词                        | 下一次设备写入采用纠正后的条件                      |
| 13   | 识别测试登录提示，接管、交还并继续                        | 原会话只产生一张接管卡；交还后观察新页面            |
| 14   | 模型等待时停止任务                                        | 停止生效后没有新增设备动作                          |
| 15   | 动作已完成后丢弃网关回执                                  | 恢复后测试 App 保存计数仍为 1；无法核对时报告不确定 |
| 16   | 动作分派前断开网关，随后恢复                              | 重新观察当前画面并继续；旧命令未注入                |
| 17   | 操作中旋转设备或改变前台页面                              | 捕获新画面后再决策，旧坐标被拒绝                    |
| 18   | 测试 App 持续动画且目标内容仍可见                         | 有界等待后继续，记录观察与执行耗时                  |
| 19   | 人为终止执行进程后重连 AVD                                | 新进程恢复检查点，旧控制权失效                      |
| 20   | 重启 AVD 并重连                                           | 测试草稿与约定的设备数据仍存在                      |

预定首轮记录网络、设备观测、模型推理、输入、页面等待、设备控制和人工介入次数。AC02–AC04、AC13、AC17 当前均缺真实 AVD 与已认证模型的联合通过证据。

## 2026-12-26 验收执行

### 真实 AVD 自动验证（脚本化模型）

- `pnpm test:phone` 6 文件 61 项全部通过（基线记录为 37 项，套件已扩充）。
- P5 journey（`RAKAZO_PHONE_TEST_SERIAL=emulator-5580 RAKAZO_PHONE_TEST_AVD=rakazo-phone-p0 pnpm test:integration --spec=android-phone-journey`）1/1 通过：一次性链接兑换、凭据文件 0600、设置页绑定、连接检查、审批后聊天打开 Settings 并滚动两次返回主页、撤销配对后网关退出。
- TEXT journey（追加 `RAKAZO_PHONE_TEST_TEXT=1`）1/1 通过：多行中文/引号/emoji 经私有管道写入并逐字读回，字段截断时停止并留在测试应用。
- `pnpm phone:text-probe` 6 项符合预期（含密码框/非编辑焦点写入前拒绝、截断标记 uncertain）。工具链补装 `platforms;android-34` 与 `build-tools;34.0.0`。
- 以上为 AC04、AC07、AC10、AC11 补齐真实 AVD 证据。AC04 的真实 AutoGLM 推理证据仍缺（见下）。

### 数据库隔离回归与一处已修复缺陷

- 83 项 Postgres 用例 82 过 1 败。失败项为 `row-security` 的 RLS 模型清点：新迁移对 `phone_bindings`、`phone_control_leases` 启用 RLS，但 `packages/db/src/database/row-security.ts` 的 `ROW_SECURITY_MODELS` 集合缺 `PhoneBinding`、`PhoneControlLease`，客户端护栏与哨兵覆盖不到这两个模型。已补入并复跑，row-security 25/25 通过。
- 其余覆盖：设备配对/会话/配对上限、host 审批、桌面转发、手机导航数据库链路、RLS 全表清点。

### 部署端到端（真实模型连接，Docker Compose）

- 共享模型连接 "AutoGLM acceptance"（chat-completions，`autoglm-phone`，图像开启）通过连接检查（HTTP 200，拉到服务端模型列表；`autoglm-phone` 不在其中，界面如实提示）。模型级设置按技术方案 §10 保存 `contextWindow 20000 / maxTokens 2048`。
- 未知兼容模型的输出上限缺陷：`autoglm-phone` 不在 `/models` 列表时默认按 reasoning 模型取 32768 输出上限，超过智谱 4096 上限，请求被 400（code 1210）拒绝；UI 配置错误如实报错、无误报成功。按 §10 保存模型级设置后消除。注意运行进程在启动时快照模型配置，改设置后需新消息而非重试旧运行。
- 聊天推理端到端通过：主模型 `glm-4.6`（同连接启用）与 `autoglm-phone` 均产生真实用量记录，机器人回复落库；消息 `blocks` 为密文存储，数据库直读不可见明文。
- 配对与绑定：`RAKAZO_DESKTOP_PHONE_PAIRING=true` 开启后一次性链接可用；宿主机 `phone:pair` 得到 0600 凭据；`phone:bind` 与设置页 `setEmulatorBinding` 均可绑定；网关以 in-app 绑定模式（`launcherPackage`）上线后 `emulatorBinding` 状态 `ready`。固定绑定（`binding` 字段）模式下设置页探针返回不可用且运行不挂载手机工具——工具挂载要求 in-app 模式的网关目录。
- 审批：真实运行产生 Ask 卡（"Open apps on the phone?"，Apps: Settings，Return home: Yes），RPC 应答通路正常（`{"ok":true}`）。

### 新发现的阻塞缺陷：phone 工具在审批关卡被误判 tainted

- 现象：真实模型调用 `phone_task` 时，effect 以正确的绑定路由（resourceId=当前 bindingId，args=Settings/return_home）落库为 `intended`，但 `phoneNavigationBeforeApproval` 的 `isRunTainted` 返回 true，工具以 `phone_navigation_unavailable`（"needs a new request in the owner's chat"）被拒，审批卡不再展示。审批后恢复的运行同样被拒（恢复产生第 2 个 attempt，命中 attempt>1 的 taint 条件）。
- 取证：容器内临时注入调试日志输出 `noBinding: false match: true tainted: true`，而对应运行 attempt 数为 1、steering 消息为 0；新建机器人（全新线程）复现；API 容器强制重建（清除全部运行态）后复现。调试补丁已随容器重建清除。
- 影响：阻塞真实 AutoGLM 决策循环启动，AC02/AC03 的"真实 AVD + 已认证模型"联合证据仍缺。脚本化模型的同一链路（journey）通过，缺陷位于真实运行的状态判定。建议优先排查 run 状态在恢复/重建路径上的 taint 传播。

### Web UI 走查（Playwright 黑盒）

- AC01：前半（创建/机器人/模型选择无手机入口泄漏）与后半（私网与不可达地址均红字报错、Save 禁用或 Try again，零"连接成功"误报）通过。AC18：Computers 空态与 "Computers are off on this server." 干净降级通过。AC15 抽样：Spaces 隔离声明与权限文案通过。console 无未捕获异常。
- 质量观察（不阻塞）：主模型为 `autoglm-phone` 时其原始动作文本（`do(action=...)`）泄漏进用户可见气泡；属主模型不具备函数调用能力时的表现，主模型应使用常规对话模型（手机决策模型走 Computer 角色）。

### 环境记录

- `compose-test.env` 追加 `RAKAZO_EXTRA_AUTH_ORIGINS`（含容器 IP 来源与回环中继，原文件备份为 `.bak`）与 `RAKAZO_DESKTOP_PHONE_PAIRING=true`。宿主机的局域网地址自宿主机本机不可达为 Docker hairpin（NAT OUTPUT 对 local 地址 DNAT 后被网桥隔离丢弃），仅影响宿主机本机，局域网访问正常。
- 测试账号：部署所有者的临时测试账号（凭据只存在于测试部署，不入库）。网关与临时中继已停止，模拟器保持运行。
- 追加：`compose-test.env` 与栈 compose 增配出口代理（`HTTP_PROXY`/`HTTPS_PROXY=<出口代理地址>`、`NODE_USE_ENV_PROXY=1`，栈 compose 的 app-environment 补了 `NODE_USE_ENV_PROXY` 映射）。修复前容器直连智谱的大负载（约 0.9MB base64 截图）往返需 3 分钟且常 500，走代理后 0.5s。
- 模拟器曾以 `ANDROID_ADB_SERVER_PORT=15587` 的环境启动并与默认 5037 adb server 并存，两个 server 互踢设备连接导致网关截屏间歇挂起；已统一为默认 5037（模拟器重启后由单一 server 管理）。

### 修复后重跑（同日）

- 三处源码修复随重跑验证：`ROW_SECURITY_MODELS` 补齐（25/25）、`keepToolStepResult` 对 `phone_task` 结果不保留（tool-step-outcomes 20/20）、`phoneNavigationBeforeApproval` 移除 taint 启发式（该检查把审批暂停自身的 attempt>1 与已存 checkpoint 一律计为污染，使设计的审批流程对真实模型不可达）。
- 修复后链路实测（真实模型 + 真实 AVD）：工具挂载 ✓ → 审批卡出现且保持 pending ✓ → RPC 批准 ✓ → effect intended→approved→executing ✓ → 网关 observe 往返（截图 720×1280 捕获并送达）✓。
- 真实 AutoGLM 决策调用成功一次（usage 8687/191 tokens），但响应未通过动作解析（"did not return one complete action"）——真实输出格式（含推理前缀与 `<answer>do(action=...)`）与解析器的期望格式需要产品级校准，属技术方案 §9 预留的 P0 校准项。
- 仍阻塞的缺陷（已取证，待产品修复）：设备控制租约在审批暂停期间过期，恢复后的后续 observe 被"Phone control is no longer held"拒绝（租约续期缺失）；同轮多卡审批中模型重发参数漂移会再出一张卡（设计如此，但与租约过期叠加后难以完成导航）。
- 调试手段记录：临时调试日志直接注入运行容器 dist（`docker exec` + node 补丁），随容器重建自动清除；源码层仅保留三处真修复。
- **新功能：右侧栏手机投影面板（含接管控制）**。用户请求在 bot 侧栏（原"电脑"投影的位置）直接查看手机画面并可接管控制。实现：设备协议的 `phonePreview`/`phoneManualApply` 放宽为允许无 run 上下文（manual 会话）；网关 `phoneRequestAllowed` 对两个方法增加 manual 持有授权分支；`UserDevices` 新增 `phoneManualPreview`/`phoneManualApply`；`/api/devices/:deviceId/` 新增 `phone-preview`/`phone-apply` 会话鉴权端点；`devices.emulatorBindingForBot` RPC（按 bot 查绑定，view 增加 deviceId）；Web 新增 `PhoneProjectionPanel`（接入 bot 面板新 "Phone" 区）。端点全链路 curl 实测：hold（gen 20）→ preview（720×1280，1.1s，frameId）→ apply home（applied）→ release ✓。注意：网关重启后内存控制态重置，面板重新执行 hold 即可（网关采纳请求的 generation）。
- **持久化部署**：三处修复已同步进栈源码并重建镜像 `rakazo-compose-test:workspace`（`ae9b1cf6fe27`，BuildKit + 栈内 buildx 配置），api/worker/migrate 已以新镜像重建，dist 验证含全部修复且无调试残留。构建注意：`--chmod` 需要 BuildKit（`DOCKER_BUILDKIT=1` + 栈内 `DOCKER_CONFIG` 的 buildx 插件）；migrate 服务需 `user: root` 覆盖（prisma engines 目录对运行用户只读，迁移引擎要写入），已在 compose-test.yml 覆盖。
- **手机投影面板的真实浏览器验证与修正**（headless Chromium 走用户路径）。面板初版有三处缺陷：`held` 初值为 `undefined` 而判断用 `!== null`，开关一打开就显示已开启却从未发出 hold；失败后的"自愈"会反复重新 hold，并与用户的手动开关互相争夺；网关的真实拒绝原因被 `bestEffort` 吞成笼统文案。另有一处设计缺口：手机停在绑定清单之外的应用时（如 Gallery），网关拒绝截图，而没有画面就无法从面板按主页键，形成死锁。修正：(1) 面板状态改用 `null`，去掉自愈，仅"控制权确实丢失"才释放，瞬时失败保持持有；(2) 预览端点返回网关的原始原因；(3) 控制模式停止 2 秒轮询（轮询会替换网关当前帧导致 `stale_frame`），改为按需刷新与操作后刷新；(4) 共享 hook 增加 `close()`；(5) 网关：**仅对不带任务上下文的手动投影**放开前台应用限制（观察与操作），画面只送达所有者浏览器；机器人导航（`phoneObserve`/`phoneApply`）与任务接管卡的限制不变。实测：Gallery 在前台时投影开启并 3 次刷新成功；Phone home `applied` 且前台切回桌面；稳定后两次点击均 `applied`；关闭后租约干净。已知：界面切换动画期间点击会被 `stale_frame` 安全检查拒绝，属预期。

## 2026-12-27 追加：应用内文本输入

- 依据官方 Open-AutoGLM 的做法：`Type` 动作通过 ADBKeyboard（`com.android.adbkeyboard`）输入。官方文档给出的 APK（master 分支，17 KB，versionName 2.0）已装到模拟器；安装后立刻启用会报“未知输入法”，稍等后成功。
- 工具新增 `enter_text`（限单个应用）。手机模型按 `phoneFieldGoal` 找到搜索框或输入框并点击聚焦（最多 3 次点击；带敏感标记的点击、滑动、启动其他应用一律拒绝），随后网关输入规划器给出的文本——模型自己给的文字不采用。测试夹具应用沿用原来的 `replace_text`。
- 网关 `keyboard.ts`：读取当前输入法 → 启用并切到 ADB 键盘 → 清空 → base64 广播输入 → 恢复原输入法。输入后截屏比对，画面未变则回报 `unknown`（任务显示不确定）；未装键盘则 `unsupported_action`，不改任何输入法设置。文本只写入绑定应用的界面。
- 审批卡显示将输入的完整文本（“Enter text on the phone”）。
- 实测（真实模型 + 真实 AVD，本地探针）：bilibili 首页 → 模型点击搜索图标 [452,71] → 第二步判定已聚焦 → 输入“征服”；搜索框显示“征服”并出现联想词，原键盘已恢复。
- 未做：回车或点击搜索按钮提交；多行文本在真实应用中的表现未验证。

## 2026-12-27 追加：机器人二选一（手机或电脑）

- 规则：一个机器人要么驱动手机，要么使用电脑，不同时使用。电脑可被多个机器人共用；一台手机只属于一个机器人（`phone_bindings` 的 `deviceId`、`botId` 各自唯一）。
- 设置：机器人侧栏的设置里新增「设备」行（电脑 / 手机，与「会话」同一种下拉）。选「手机」时只列出未被绑定的手机，弹窗确认后绑定；选「电脑」且已绑手机时先确认再解绑。
- 服务端：绑手机的同一事务里关闭该机器人的「使用我的电脑」；之后只要还绑着手机，任何保存都会把这项权限保持关闭（含规则上线前建立的旧绑定）。
- 运行时：绑了手机的机器人不再获得电脑屏幕类工具（`computer_observe`、`computer_act`、`request_takeover`、页面浏览器）和主人电脑上的工具（`user_computer_*`、屏幕工具、Mac 应用）；它自己的文件与 shell 不受影响。
- 界面：绑了手机的机器人只显示手机一栏，电脑相关开关隐藏；未绑定的机器人只显示电脑一栏。手机端机器人设置里，绑了手机时不再出现「使用我的电脑」；手机端的绑定入口仍在「设置 → 电脑」里按设备绑定。
- 验证：网页单测 52 + 371 通过（含设备行的 4 个用例），工具选择 18 个通过，手机导航数据库旅程 14 个通过（含绑定后权限被关闭、再保存仍保持关闭的断言）。
