import { type DefaultTreeAdapterTypes, parse } from 'parse5';
import type { CatalogBookItem } from '../types';

type Element = DefaultTreeAdapterTypes.Element;
type Options = { offset: number } & ({ query: string } | { days: number });

const origin = 'https://sejong.nl.go.kr';
const arrivalsPath = '/search/newBookListAll.do?menuId=O241&upperMenuId=O200';
const pageSize = 10;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unrecognized Sejong catalog response');
}

function attr(element: Element, name: string) {
  return element.attrs.find((a) => a.name === name)?.value;
}

function children(node: DefaultTreeAdapterTypes.ParentNode) {
  return node.childNodes.filter(
    (child): child is Element => 'tagName' in child,
  );
}

function* descendants(
  node: DefaultTreeAdapterTypes.ParentNode,
): Generator<Element> {
  for (const child of children(node)) {
    yield child;
    yield* descendants(child);
  }
}

function text(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(text).join('') : '';
}

function label(node: Element) {
  return text(node).replace(/\s+/g, ' ').trim();
}

function byId(root: DefaultTreeAdapterTypes.ParentNode, id: string) {
  for (const node of descendants(root)) {
    if (attr(node, 'id') === id) return node;
  }
  throw new Error('Missing Sejong catalog field');
}

function selectedValue(root: Element, id: string) {
  const option = children(byId(root, id)).find(
    (el) => attr(el, 'selected') !== undefined,
  );
  return option && attr(option, 'value');
}

function parseBook(row: Element): CatalogBookItem {
  const elements = [...descendants(row)];
  const title = elements.find((el) => attr(el, 'class') === 'booktit');
  const links = elements
    .map((el) => attr(el, 'href'))
    .filter((href) => href?.startsWith('javascript:fn_searchStorageDetail('));
  check(title && label(title) && links.length === 1);
  const detail = links[0]?.match(
    /^javascript:fn_searchStorageDetail\('([^'\s]+)','([^']+)','[^']*','\d+'\)$/,
  );
  check(detail);
  check(detail[2].endsWith(`_${detail[1]}`));
  const id = detail[1];

  function field(name: string) {
    const li = elements.find(
      (el) =>
        el.tagName === 'li' &&
        label(el).replace(/^·/, '').startsWith(`${name}:`),
    );
    return li ? label(li).split(':').slice(1).join(':').trim() || null : null;
  }
  const publisher = field('발행처');
  const year = field('발행연도');
  const photo = elements.find((el) => attr(el, 'class') === 'bookPhoto');
  const img =
    photo && [...descendants(photo)].find((el) => el.tagName === 'img');
  const src = img && attr(img, 'src');
  const cover = src && new URL(src, origin);
  return {
    library: 'sejong',
    id,
    title: label(title),
    author: field('저자') ?? '저자 미상',
    publisher,
    year,
    publication: [publisher, year].filter(Boolean).join(', '),
    coverUrl:
      cover && cover.origin === origin && cover.pathname.startsWith('/data/')
        ? cover.href
        : null,
    materialType: (photo && label(photo)) || null,
    isbn: null,
    branchVolumes: [],
    availability: null,
  };
}

function parseCatalog(html: string, options: Options, page: string) {
  const content = byId(parse(html), 'contentDrt');
  const search = 'query' in options;
  const root = search ? content : byId(content, 'searchVO');
  check(selectedValue(root, 'pageUnit') === String(pageSize));
  let count: string | undefined;
  if (search) {
    check(
      attr(byId(root, 'kwd1'), 'value') === options.query &&
        attr(byId(root, 'subCategory1'), 'value') === 'book',
    );
    const category = children(root).find(
      (el) => attr(el, 'class') === 'category',
    );
    check(category);
    const selected = [...descendants(category)].find(
      (el) => attr(el, 'class') === 'selected',
    );
    count = selected && label(selected).match(/^단행\s*\(([\d,]+)\)$/)?.[1];
  } else {
    check(
      attr(root, 'action') === arrivalsPath &&
        selectedValue(root, 'dt_gap') === String(options.days),
    );
    const summary = [...descendants(root)].find(
      (el) => attr(el, 'class') === 'btn_ebox',
    );
    count =
      summary && label(summary).match(/^배가일 최근 순 \/ 총 ([\d,]+)건$/)?.[1];
  }
  check(count && /^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(count));
  const totalCount = Number(count.replaceAll(',', ''));
  check(Number.isSafeInteger(totalCount));

  // Policy documents have their own bookList, sometimes nested in the catalog list.
  let list: Element | undefined;
  for (const el of children(root)) {
    if (attr(el, 'id') === 'policyTab') break;
    if (el.tagName === 'ul' && attr(el, 'class') === 'bookList') {
      check(!list);
      list = el;
    }
  }
  check(list);
  const rows = children(list).filter((el) => el.tagName === 'li');
  if (search && totalCount === 0) {
    check(
      page === '1' &&
        rows.length === 1 &&
        label(rows[0]).endsWith('에 대한 검색 결과가 없습니다.'),
    );
    const term = [...descendants(rows[0])].find(
      (el) => attr(el, 'class') === 'noSearchFontC',
    );
    check(term && text(term).trim() === options.query);
    check(
      ![...descendants(list)].some((el) => attr(el, 'class') === 'booktit'),
    );
    return { items: [], totalCount };
  }

  const pagination = [...descendants(root)].find(
    (el) => attr(el, 'class') === 'paginate',
  );
  check(pagination && attr(byId(pagination, 'pageIndex'), 'value') === page);
  const current = children(pagination).find((el) => attr(el, 'class') === 'on');
  check(current && label(current) === page);
  check(
    (totalCount === 0 &&
      options.offset === 0 &&
      !label(list) &&
      !children(list).length) ||
      totalCount > options.offset,
  );
  check(rows.length === Math.min(pageSize, totalCount - options.offset));
  const items = rows.map(parseBook);
  check(new Set(items.map((item) => item.id)).size === items.length);
  return { items, totalCount };
}

export async function fetchSejongCatalog(options: Options) {
  const page = String(options.offset / pageSize + 1);
  const search = 'query' in options;
  const body = new URLSearchParams({
    pageIndex: page,
    pageUnit: String(pageSize),
  });
  if (search) {
    body.set('menuId', 'O201');
    body.set('upperMenuId', 'O200');
    body.set('kwd', options.query);
    body.set('topF1', '');
    body.set('subCategory', 'book');
  } else {
    body.set('dt_gap', String(options.days));
  }
  const path = search ? '/search/searchStorage.do' : arrivalsPath;
  const response = await fetch(origin + path, {
    method: 'POST',
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Sejong catalog request failed');
  return parseCatalog(await response.text(), options, page);
}
