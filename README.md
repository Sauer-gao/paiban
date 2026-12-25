# 拍板 PaiBan

焊完拍张照，对着嘉立创EDA 的 `.eprj3` 工程，逐个核对有没有漏焊、有没有焊反。

#嘉立创EDA AI生态热身赛

## 解决什么问题

手工焊接或小批量贴片之后，要拿着板子和图纸来回对照，元件一多就容易看漏。拍板把照片按工程里的板框摆正，再把每个元件的照片和工程图并排放在一起：

- 自动标出疑似漏焊的元件，排在最前面
- 用红点标出 1 脚，方便核对二极管、芯片的方向
- 用键盘 1 到 4 快速确认，最后导出表格

照片只在本机处理，不上传。生成的网页是单个文件，断网也能用。

## 安装

需要 Node.js 20 或更新版本，没有其他依赖。

```shell
git clone <仓库地址> paiban
cd paiban
npm test
```

## 使用

```shell
node src/cli.js build <工程文件夹> -o 核对.html
```

双击打开 `核对.html`，选照片，依次点电路板的左上、右上、右下、左下角，再点“开始核对”。

拍照时从正上方拍，四个角都要拍到，避开反光。

命令行也能核对，适合脚本调用（只支持 PNG）：

```shell
node src/cli.js check <工程文件夹> --photo 照片.png --points "x,y x,y x,y x,y"
```

退出码：0 没发现漏焊，1 有疑似漏焊，2 出错。

## 三个可运行的案例

案例用仓库自带的样例工程和模拟照片，不需要安装嘉立创EDA。先执行 `mkdir out`。

| 案例 | 运行命令 | 预期结果 |
| --- | --- | --- |
| 一、全部焊好 | `node src/cli.js synth examples/rc-board -o out/1.png` | 核对后 6 个都是“有元件”，退出码 0 |
| 二、少焊 R2 和 C2 | `node src/cli.js synth examples/rc-board --missing R2,C2 -o out/2.png` | 核对后正好 C2、R2 是“疑似漏焊”，退出码 1 |
| 三、黑色板子（异常情况） | `node src/cli.js synth examples/rc-board --mask black --missing R2 -o out/3.png` | R2 是“要人工看”，不乱下结论，退出码 0 |

每张模拟照片的四角坐标相同，核对命令是：

```shell
node src/cli.js check examples/rc-board --photo out/2.png --points "150,120 1050,90 1090,800 110,770"
```

想直接看网页效果：

```shell
node src/cli.js build examples/rc-board --demo R2,C2 -o out/demo.html
```

## 怎么判断漏焊

没焊元件时，两个焊盘之间露出的是板子本身的颜色；焊了元件，那里是元件本体的颜色。拍板先从元件周围取板面的颜色，再看本体位置有多少和板面一样。超过七成报疑似漏焊，低于三成半算有元件，中间的交给人看。

下面几种情况一律返回“要人工看”并说明原因：板子颜色太接近黑、白、灰，照片里元件太小，反光太强，元件超出照片，元件下面全是焊盘。

## 现有限制

- 自动判断目前只在模拟照片上测过，**还没有用真实照片统计过准确率**。
- 只自动判断漏焊。方向、虚焊、错料要靠人对照图片确认。
- 定位按板框的外接矩形取四角，圆形或异形板暂时不好点。
- 背面元件按“先左右翻转、再旋转”处理，还没有用真实的双面工程核对过。
- 只支持 `.eprj3` 文件夹工程，读取时不修改工程。

目标和完成情况见 [验收表](docs/acceptance.md)。

## 许可

代码用 MIT 许可。`examples/rc-board` 来自 [easyeda/kicad-to-easyeda-eprj3](https://github.com/easyeda/kicad-to-easyeda-eprj3)，用 Apache-2.0 许可，见 [examples/NOTICE.md](examples/NOTICE.md)。
