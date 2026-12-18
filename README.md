# Grammar Explanation and Practice

英语语法讲解与在线练习课程。总目录按词法和句法组织，首个开放板块是 S04 时态与主谓一致。

- [课程总目录（学生）](https://baiiugun.github.io/Grammar-Explanation-and-Practice/)
- [S04 学习与练习](https://baiiugun.github.io/Grammar-Explanation-and-Practice/study.html?module=S04)
- [教师工作台](https://baiiugun.github.io/Grammar-Explanation-and-Practice/%E4%BD%9C%E7%AD%94%E4%B8%8E%E4%BB%BB%E5%8A%A1-%E8%80%81%E5%B8%88%E7%99%BB%E5%BD%95%E7%89%88%E6%9C%AC.html)

## 课堂使用

1. 老师进入教师工作台，以既有教师账户登录，复制课堂加入链接给学生，或按姓名拼音缩写生成个人学习链接。
2. 学生打开对应课程，按总览、讲解、选一选、写一写的 Tab 学习。输入缩写即可凭课堂加入码首次登记，之后使用个人学习链接恢复记录。点击「提交」同步作答并查看参考答案及判断依据。
3. 老师在「布置任务」选择学生和题组（默认回练），可填写截止时间。在「学生与进度」查看已答、已提交、任务进度及自主练习。在「批改与导出」筛选学生、批量批改写一写、添加反馈，并导出单一 Markdown 或批量 ZIP。
4. 教师试做使用教师身份，供课前核对题目及答案。教师个人试做记录与学生名册分开。

## 现行 S04 课程

| 内容 | 题组 | 题量 | 载体 |
|---|---:|---:|---|
| 课堂精练 | 29 | 174 | 互动学习 |
| 板块回练 | 6 | 72 | 互动学习与纸质 PDF |
| 全讲综合回练 | 1 | 36 | 互动学习与纸质 PDF |
| 全讲合计 | 36 | 282 | 192 选择、90 整句中译英 |

纸质板块回练册 14 页（教师答案 1 页）。全讲回练册含六个板块与最终 36 题，20 页（教师答案 2 页）。题组号、题面、顺序、答案、讲解源稿保持同版，纸质页码由源稿生成。

## 维护与发布

课程项目保留含答案的全讲统一源稿。`scripts/export_module.py` 从同一主源生成 `docs/data/catalog.json`、不可变课程版本 JSON、同课堂稿导出的开场/小结补充内容、纸质学生 PDF 和本地私用题库 SQL。新课程沿用 W/S 课程编号。已有任务依赖原课程版本，保留目录中的历史版本映射。教师答案与私用 SQL 存放于课程材料或本机部署目录。

Web 前端由 GitHub Pages 发布 `main` 分支的 `/docs`。浏览器配置中使用 Supabase 项目公开 anon key。数据库安装脚本 `supabase/01-grammar-platform.sql` 建立独立 `gep_private` schema 和 `gep_*` RPC，复用系统现有的 `public.is_teacher()` 权限判断。课程题库由老师执行本机生成的 `部署-老师执行/一次运行-语法平台与<板块>题库.sql`。发布前核验课程版本及 SHA-256 摘要，确认 `gep_release_status` 返回 `true`。

本机审查运行 `npm ci` 和 `npm test`，浏览器全流程检查运行 `node tests/browser.e2e.mjs`（需要 Chrome 及本地私用题库 SQL，测试使用隔离数据库）。

继续维护先读 [AGENTS.md](AGENTS.md) 与 [操作记录.md](操作记录.md)。
