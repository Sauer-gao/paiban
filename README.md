# 拍板 PaiBan

焊完拍张照，对着嘉立创EDA 的 `.eprj3` 工程，自动找出哪个元件漏焊了。

#嘉立创EDA AI生态热身赛

## 解决什么问题

手工焊接或小批量贴片之后，要拿着板子和图纸来回对照，元件一多就容易看漏。用拍板只要拍一张照片：

- 自动在照片里认出板子，不用摆正，也不用点四个角
- 自动标出疑似漏焊的元件，排在最前面
- 拿不准的单独列出来请人看，不硬猜
- 把每个元件的照片和工程图并排放大，红点标出 1 脚，方便核对方向

照片只在本机处理，不上传。生成的网页是单个文件，断网也能用。

## 在真实照片上有多准

用 33 块开源电路板的 46 张公开照片测，都是别人拍的，和工程一一对应。答案由人工看照片得到。

| 项目 | 结果 |
| --- | --- |
| 自动认出板子的位置 | 46 张里 38 张，其余 8 张会说“没把握”，请人点角 |
| 核对的元件 | 1147 个 |
| 给出结论的 | 852 个，错 1 个 |
| 漏报（没焊却说有） | 0 |
| 误报（焊了却说漏焊） | 1（绿色模块装在绿色板子上） |
| 交给人看的 | 295 个，多数是照片太小或太糊 |

这些照片调试时都用过，所以这组数字偏乐观。更可信的是**盲测**：先定死代码，再找没见过的板子，只跑一次。

| 盲测 | 照片 | 自动认出 | 元件 | 给出结论 | 说错 |
| --- | --- | --- | --- | --- | --- |
| 第一次 | 7 | 5 | 250 | 211 | 8（漏报 6，误报 2） |
| 第二次 | 8 | 6 | 230 | 110 | 3（误报 2，把一处铜皮跳线当成元件 1） |
| 第三次 | 10 | 8 | 255 | 240 | 1（误报 1） |

每次盲测后都按错的地方改过代码。第三次的照片大多是厂家拍的产品照，比手机随手拍的清楚，自己拍的照片效果可能差一些。

想自己重跑，见[重跑准确率测试](#重跑准确率测试)。

## 安装

需要 Node.js 20 或更新版本，没有其他依赖。

```shell
git clone <仓库地址> paiban
cd paiban
npm test
```

## 使用

生成核对网页，双击打开，选照片就行：

```shell
node src/cli.js build <工程文件夹> -o 核对.html
```

或者直接用命令行：

```shell
node src/cli.js check <工程文件夹> --photo 照片.jpg -o 结果.png
```

`结果.png` 是摆正后的照片，红框疑似漏焊，黄框要人工看，绿框有元件。

退出码：0 没发现漏焊，1 有疑似漏焊，2 出错，3 没把握找准板子所以没有核对。遇到 3 可以换一张照片，或者用 `--points` 指出四个角。

**怎么拍**：从正上方拍，四个角都要拍到，板子占满画面，避开反光。

## 给 AI 助手用

[skills/paiban/SKILL.md](skills/paiban/SKILL.md) 教 AI 助手使用拍板。流程是：拍板先把有把握的都判断完，再把拿不准的元件裁成“照片 | 工程图”小图，由能看图的 AI 逐张看，最后汇总给人。

```shell
node src/cli.js check <工程文件夹> --photo 照片.jpg --json --crops 小图
```

拍板本身不调用任何模型，不需要密钥。

## 四个可运行的案例

不需要安装嘉立创EDA。先执行 `mkdir out`。

**案例一：真实照片。** 照片里的 C4 和 J3 没焊，板子作者的说明里也写了 J3 未装、C4 选装。

```shell
node src/cli.js check examples/powermux54 --photo examples/powermux54/photo-top.jpg -o out/real.png
```

预期：75 个元件，疑似漏焊正好是 C4 和 J3，退出码 1。想看网页效果：

```shell
node src/cli.js build examples/powermux54 --photo examples/powermux54/photo-top.jpg -o out/real.html
```

**案例二：全部焊好。** 用模拟照片，预期 6 个都是“有元件”，退出码 0。

```shell
node src/cli.js synth examples/rc-board -o out/2.png
node src/cli.js check examples/rc-board --photo out/2.png
```

**案例三：黑色板子，看不准。** 少焊了 R2，但黑板子和黑色元件分不清，预期 R2 是“要人工看”，不乱下结论，退出码 0。

```shell
node src/cli.js synth examples/rc-board --mask black --missing R2 -o out/3.png
node src/cli.js check examples/rc-board --photo out/3.png
```

**案例四：照片和工程不是同一块板。** 预期拒绝核对，退出码 3。

```shell
node src/cli.js check examples/rc-board --photo examples/powermux54/photo-top.jpg
```

## 怎么判断的

1. **找板子**：按工程画一张“哪里该露出板面”的样板，在照片里找最吻合的位置和角度。第一名要明显好过第二名才算数。
2. **判断漏焊**：没焊元件时，元件的位置露出的是板子的颜色；焊了元件，露出的是元件本体。同时看颜色、焊盘和孔里有没有焊锡。
3. **拿不准就说拿不准**：照片太小、有反光、板子是黑白灰色、孔里像是有焊锡，或者位置挪一两个像素结论就变，都返回“要人工看”并写明原因。

## 现有限制

- 只自动判断漏焊。方向、虚焊、错料要靠人或 AI 对照小图确认。
- 黑色、白色、灰色的板子大多只能给出“要人工看”。
- 颜色和板子一样的模块可能误报，例如绿色模块装在绿色板子上。
- 斜着拍、手拿着拍、元件特别密的照片，常常认不出板子，要手动点四个角。
- 测试用的工程都是从 KiCad 转换来的，还没有用嘉立创EDA 里直接画的工程配真实照片测过。
- 只支持 `.eprj3` 文件夹工程，读取时不修改工程。

目标和完成情况见 [验收表](docs/acceptance.md)。

## 重跑准确率测试

照片版权归原作者，仓库里只记了出处，脚本会从原仓库下载。需要联网，大约两分钟：

```shell
git clone https://github.com/easyeda/kicad-to-easyeda-eprj3 out/converter
node bench/run.mjs --converter out/converter
```

照片出处、版本和人工答案都在 [bench/boards.json](bench/boards.json)。

## 许可

代码用 MIT 许可，见 [LICENSE](LICENSE)。`examples` 里的两块板用各自原来的许可，见 [examples/NOTICE.md](examples/NOTICE.md)。
