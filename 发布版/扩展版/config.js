/* 构建标记：开发版 true，发布版由 tools/build-release.js 置 false。
 * 仅 DEV_MODE=true 时选项页才加载 debug/dcc.js 并显示 DCC 入口；发布版不含该目录。 */
var CDX_DEV_MODE = false;
