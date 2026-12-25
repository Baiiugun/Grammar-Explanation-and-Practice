"""Prepare local S06 source copies for the C08 formal-object correction."""

import argparse
from dataclasses import dataclass
from pathlib import Path
import json

if __package__:
    from .export_module import json_file
else:
    from export_module import json_file


@dataclass(frozen=True)
class Example:
    number: str
    qualifier: str
    old_translation: str
    translation: str
    old_reason: str
    reason: str


EXAMPLES = (
    Example(
        '22', ' in the local shops',
        '他觉得当地商店里很多产品都是中国制造的，这很有趣。',
        '当地商店里有那么多产品是中国制造的，他觉得这件事很有趣。',
        '他觉得什么有趣？先读 He found it interesting，再把 that 到 China 整个包进去。'
        '当地商店里有那么多中国制造的产品，这件事令他觉得有趣。were made 是从句的被动谓语。',
        '他觉得什么有趣？「当地商店里有那么多产品是中国制造的」这件事。'
        'it 是形式宾语，先占住宾语的位置。真正的宾语是从 that 到 China 的整个从句。'
        'interesting 是宾补，found 是主句谓语，were made 是从句的被动谓语。',
    ),
    Example(
        '26', '',
        '他觉得很多产品都是中国制造的，这件事很有趣。',
        '有那么多产品是中国制造的，他觉得这件事很有趣。',
        '与例 22 相比，省去 in the local shops 后，found it interesting 仍表示「觉得……有趣」。'
        'found 在这里给后面整件事下判断。把 find 和结构一起记，才不会读成「找到」。',
        '他觉得什么有趣？「有那么多产品是中国制造的」这件事。'
        '与例 22 相比，这里省去了 in the local shops。it 仍是形式宾语，真正的宾语是从 that 到 China 的整个从句。'
        'interesting 作宾补，说明他对这件事的看法。found 和 were made 分别是主句和从句的谓语。',
    ),
)

OLD_INTRO = '形式主语讲完，捎带手把形式宾语也讲了。it 这次站在哪里？看它是在谓语前帮主语占位置，还是到了 make、find 后面给宾语占位置。'
PAIR_NOTE = '互动页的例 22 和例 26 用同样的蓝色下划线标出占位的 it 和真正的宾语，也就是后面完整的 that 从句。'
OBJECT_LINE = 'text-decoration:underline;text-decoration-color:#2563a5;text-decoration-thickness:1.5px;text-underline-offset:.16em'


def replace_once(text, old, new, context):
    if text.count(old) != 1:
        raise ValueError(f'S06 / C08 · {context}：原稿与本次勘误所依据的文本不一致')
    return text.replace(old, new, 1)


def mark(role, content):
    return f'<span class="object-link" data-object-role="{role}" style="{OBJECT_LINE}">{content}</span>'


def revise_lecture(markup):
    markup = replace_once(markup, f'<p>{OLD_INTRO}</p>',
                          f'<p>{OLD_INTRO}</p><p>{PAIR_NOTE}</p>', '讲解导语')
    markup = replace_once(markup, '<th>真正要说的内容</th>', '<th>真正的宾语</th>', '表格表头')
    for complement in ('possible', 'interesting'):
        old_cell = f'<td>{complement}</td>'
        nowrap_cell = f'<td style="white-space:nowrap;overflow-wrap:normal">{complement}</td>'
        markup = replace_once(markup, old_cell, nowrap_cell, '表格宾补列')
    for example in EXAMPLES:
        clause = f'that so many products{example.qualifier} <b class="orange">were made</b> in China'
        old = f'<b class="dual">it</b> interesting {clause}.'
        updated = f'{mark("placeholder", "it")} interesting {mark("clause", clause)}.'
        context = f'例 {example.number}'
        markup = replace_once(markup, old, updated, context)
        markup = replace_once(markup, example.old_translation, example.translation, context + ' 译文')
        markup = replace_once(markup, example.old_reason, example.reason, context + ' 讲解')
    return markup


def revise_notes(notes):
    heading = '### 01-f 形式宾语以及 make 和 find {#s1f}'
    end = '[去练习 课堂精练 C08](S06-互动学习.html#C08/choice)'
    start_at = notes.index(heading)
    stop_at = notes.index(end, start_at)
    original = notes[start_at:stop_at]
    updated = replace_once(original, OLD_INTRO, OLD_INTRO + '\n\n' + PAIR_NOTE, '讲解笔记导语')
    updated = replace_once(updated, '|真正要说的内容|', '|真正的宾语|', '讲解笔记表头')
    for example in EXAMPLES:
        context = f'讲解笔记 例 {example.number}'
        updated = replace_once(updated, example.old_translation, example.translation, context + ' 译文')
        updated = replace_once(updated, example.old_reason, example.reason, context)
    return notes[:start_at] + updated + notes[stop_at:]


def prepare(source, output):
    if source.resolve() == output.resolve():
        raise ValueError('请使用另一目录保存修订工作副本')
    master_path = source / 'S06-统一内容.json'
    page_path = source / 'S06-互动学习.html'
    notes_path = source / 'S06-课堂讲解笔记.md'
    master = json.loads(master_path.read_text(encoding='utf-8'))
    if master['module_id'] != 'S06':
        raise ValueError('统一稿课程编号须为 S06')
    group = next(group for group in master['groups'] if group['id'] == 'C08')
    previous = group['lecture']
    group['lecture'] = revise_lecture(previous)
    page = replace_once(page_path.read_text(encoding='utf-8'), previous, group['lecture'], '互动页讲解')
    notes = revise_notes(notes_path.read_text(encoding='utf-8'))

    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    json_file(output / master_path.name, master)
    (output / page_path.name).write_text(page, encoding='utf-8')
    (output / notes_path.name).write_text(notes, encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    try:
        prepare(args.source, args.output)
    except ValueError as error:
        parser.exit(1, f'{error}\n')
