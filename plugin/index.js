// 嘉立创EDA 专业版插件的入口：菜单点一下，打开核对窗口。读工程、核对都在窗口里做，见 src/app.html。
// 这里只能用 eda 提供的接口，没有 window 和 document。
const ID = 'paiban';

export function activate() { /* 不需要开机启动 */ }

export async function check() {
  try {
    // 已经开着，就别重开，免得丢了核对到一半的结果。查有没有开着的接口 4.2 版才有，旧版直接打开
    if (await eda.sys_IFrame.isIFrameAlreadyExist?.(ID)) { await eda.sys_IFrame.showIFrame(ID); return; }
    if (await eda.sys_IFrame.openIFrame('/iframe/index.html', 1120, 720, ID, { title: '拍板：用照片找漏焊', maximizeButton: true, minimizeButton: true, grayscaleMask: false })) return;
    throw new Error('编辑器没有打开窗口');
  } catch (e) { eda.sys_Dialog.showInformationMessage(`核对窗口打不开：${e.message}`, '拍板'); }
}

export function about() {
  eda.sys_Dialog.showInformationMessage(`拍板 ${VERSION}。焊完给板子拍张照，和当前 PCB 对照，标出疑似漏焊的元件。照片只在本机处理，不会上传。源代码：github.com/Sauer-gao/paiban`, '关于拍板');
}
