import { decodeHTML } from 'entities'

interface Node {
  type: string
  content?: Node[]
  text?: string
  attrs?: Record<string, string | number | boolean>
  marks?: Mark[]
}

interface Mark {
  type: string
  attrs?: Record<string, string | number | boolean>
}

interface MarkRule extends Mark {
  mark: {
    type: string
  }
}

interface NodeRule extends Node {
  node: Node
}

interface Data {
  input: string
  config: ParseHTMLConfig

  // state
  state: typeof State[keyof typeof State]
  code: number
  char: string
  tag: Node | null
  attrName: string
  attrQuote: number
  marks: Mark[]

  // pos
  index: number
  start: number
  end: number

  // json
  stack: (Node | Mark[])[]
  doc: Node
}

export interface ParseHTMLConfig {
  /** 标签别名，用于更改 tag 名称，也可以根据父子关系修改，如 'audio > p' */
  alias?: Record<string, string>
  /** 节点覆盖规则，用于自定义节点类型和属性 */
  nodeRule?: NodeRule[]
  /** 节点解析为编辑器 marks。类似 tiptap 的 mark 规则，将包裹修饰的标签，转换为 marks 属性 */
  markRule?: MarkRule[]
  /** 自定义自闭合标签（注意：如果标签自带反斜杠，则无需配置，例如 `<note />`）*/
  selfClose?: string[]
}


const State = {
  Text: 1,

  // tag
  BeforeTagName: 2,
  InTagName: 3,
  BeforeClosingTagName: 4,
  InClosingTagName: 5,
  InExclamation: 6,

  // attr
  BeforeAttrName: 7,
  InAttrName: 8,
  BeforeAttrValue: 9,
  InAttrValue: 10
}

const CharCodes = {
  // tag wrapper
  Lt:  0x3c, // "<"
  Slash: 0x2f, // "/"
  Gt: 0x3e, // ">"
  Exclamation: 0x21, // "!"

  // attr
  Eq: 0x3d, // "="
  DoubleQuote: 0x22, // '"'
  SingleQuote: 0x27, // "'"

  // whitespace
  Space: 0x20, // " "
  Tab: 0x9, // "\t"
  NewLine: 0xa, // "\n"
  CarriageReturn: 0xd, // "\r"
  FormFeed: 0xc, // "\f"
  VerticalTab: 0xb, // "\v"
}

const SelfClosingTags: Record<string, boolean> = {
  'area': true,
  'base': true,
  'br': true,
  'col': true,
  'embed': true,
  'hr': true,
  'img': true,
  'input': true,
  'link': true,
  'meta': true,
  'param': true,
  'source': true,
  'track': true,
  'wbr': true
}

/**
 * @see https://wx7vyvopbx.feishu.cn/docx/ST7add9rtohkcVxz11gcUFvxnUh
 */
export const parseHTML = (input: string, config: ParseHTMLConfig = {}) => {
  const d: Data = reset()
  d.input = input
  d.config = config

  while (d.index < d.input.length) {
    d.code = d.input.charCodeAt(d.index)
    d.char = d.input[d.index]

    switch (d.state) {
      case State.Text: {
        stateText(d)
        break
      }
      case State.BeforeTagName: {
        stateBeforeTagName(d)
        break
      }
      case State.InTagName: {
        stateInTagName(d)
        break
      }
      case State.BeforeClosingTagName: {
        stateBeforeClosingTagName(d)
        break
      }
      case State.InClosingTagName: {
        stateInClosingTagName(d)
        break
      }
      case State.BeforeAttrName: {
        stateBeforeAttrName(d)
        break
      }
      case State.InAttrName: {
        stateInAttrName(d)
        break
      }
      case State.BeforeAttrValue: {
        stateBeforeAttrValue(d)
        break
      }
      case State.InAttrValue: {
        stateInAttrValue(d)
        break
      }
      case State.InExclamation: {
        stateInExclamation(d)
        break
      }
    }

    d.index += 1
  }

  finalize(d)

  return d
}

const reset = () : Data => {
  const doc = {type: 'doc'}
  return {
    input: '',
    config: {},

    // state
    state: State.Text,
    code: 0,
    char: '',
    tag: null,
    attrName: '',
    attrQuote: 0,
    marks: [],

    // pos
    index: 0,
    start: 0,
    end: 0,

    // json
    stack: [doc],
    doc
  }
}

const stateText = (d: Data) => {
  if (d.code === CharCodes.Lt) {
    elementText(d)

    d.state = State.BeforeTagName
    d.start = d.index
  }
}

const stateBeforeTagName = (d: Data) => {
  if (d.code === CharCodes.Slash) {
    d.state = State.BeforeClosingTagName

  // 注释 or 条件注释 or doctype
  } else if (d.code === CharCodes.Exclamation) {
    d.state = State.InExclamation
    d.start = d.index - 1

  } else if (!isWhitespace(d.code)) {
    d.state = State.InTagName
    d.start = d.index
  }
}

const stateInTagName = (d: Data) => {
  // 不带属性的标签
  if (d.code === CharCodes.Gt) {
    tagName(d)
    elementStart(d, true)

    d.state = State.Text
    d.start = d.index + 1

  // 自闭合标签
  } else if (d.code === CharCodes.Slash) {
    tagName(d)
    elementStart(d)

    d.state = State.InClosingTagName

  // 前面 content 内有 < 号（如 <p> 1 < 2 </p>）
  } else if (d.code === CharCodes.Lt) {
    const index = backwardTo(d, CharCodes.Lt)

    if (index) {
      d.start = index
      stateText(d)
    }

  // 可能带属性的标签
  } else if (isWhitespace(d.code)) {
    tagName(d)
    d.state = State.BeforeAttrName
    d.start = d.index + 1
  }
}

const stateBeforeClosingTagName = (d: Data) => {
  d.state = State.InClosingTagName
  d.start = d.index
}

const stateInClosingTagName = (d: Data) => {
  if (d.code === CharCodes.Gt) {
    elementEnd(d)

    d.state = State.Text
    d.start = d.index + 1
  }
}

const stateBeforeAttrName = (d: Data) => {
  // 标签结束
  if (d.code === CharCodes.Gt) {
    elementStart(d, true)
    d.state = State.Text
    d.start = d.index + 1

  // 自闭合标签
  } else if (d.code === CharCodes.Slash) {
    elementStart(d)
    d.state = State.InClosingTagName

  // 前面 content 内有 < 号（如 <p> 1 < 2 </p>）
  } else if (d.code === CharCodes.Lt) {
    const index = backwardTo(d, CharCodes.Lt)

    if (index) {
      d.start = index
      stateText(d)
    }

  } else if (!isWhitespace(d.code)) {
    d.state = State.InAttrName
    d.start = d.index
  }
}

const stateInAttrName = (d: Data) => {
  if (d.code === CharCodes.Gt) {
    attrName(d)
    elementStart(d, true)

    d.state = State.Text
    d.start = d.index + 1

  } else if (d.code === CharCodes.Eq) {
    attrName(d)
    d.state = State.BeforeAttrValue
    d.start = d.index + 1

  } else if (isWhitespace(d.code)) {
    attrName(d)
    d.state = State.BeforeAttrName
    d.start = d.index + 1
  }
}

const stateBeforeAttrValue = (d: Data) => {
  // 引号
  if (d.code === CharCodes.DoubleQuote || d.code === CharCodes.SingleQuote) {
    d.attrQuote = d.code
    d.state = State.InAttrValue
    d.start = d.index + 1

  // 无引号
  } else if (!isWhitespace(d.code)) {
    d.attrQuote = 0
    d.state = State.InAttrValue
    d.start = d.index
  }
}

const stateInAttrValue = (d: Data) => {
  // 有引号时，直接去找对应的结尾引号
  if (d.attrQuote) {
    if (d.code === d.attrQuote) {
      attrValue(d)

      d.state = State.BeforeAttrName
      d.start = d.index + 1
    }

  } else if (d.code === CharCodes.Gt) {
    attrValue(d)
    elementStart(d, true)

    d.state = State.Text
    d.start = d.index + 1

  } else if (isWhitespace(d.code)) {
    attrValue(d)

    d.state = State.BeforeAttrName
    d.start = d.index + 1
  }
}

const stateInExclamation = (d: Data) => {
  if (d.code === CharCodes.Gt) {
    // 这里的内容不会被解析，跳过
    d.state = State.Text
    d.start = d.index + 1
  }
}

const finalize = (d: Data) => {
  if (d.state === State.Text) {
    elementText(d)
  }
}

const isWhitespace = (c: number): boolean => {
    return (
      c === CharCodes.Space ||
      c === CharCodes.Tab ||
      c === CharCodes.NewLine ||
      c === CharCodes.CarriageReturn ||
      c === CharCodes.FormFeed ||
      c === CharCodes.VerticalTab
    )
}

const backwardTo = (d: Data, c: number) => {
  let index = d.index

  while (index > 0) {
    index -= 1
    if (d.input.charCodeAt(index) === c) break
  }

  return index
}

const tagName = (d: Data) => {
  let tagName = d.input.slice(d.start, d.index).toLowerCase().trim().replace(/\/$/, '')

  const parentNode = getParentNode(d)

  // 别名
  if (d.config.alias) {
    if (d.config.alias[parentNode.type + ' > ' + tagName]) {
      tagName = d.config.alias[parentNode.type + ' > ' + tagName]

    } else if (d.config.alias[tagName]) {
      tagName = d.config.alias[tagName]
    }
  }

  d.tag = {type: tagName}
}

const attrName = (d: Data) => {
  // 属性名转为小写
  const attrName = d.input.slice(d.start, d.index).toLowerCase().trim()
  if (!d.tag!.attrs) d.tag!.attrs = {}
  d.tag!.attrs[attrName] = true // 默认值为 true
  d.attrName = attrName
}

const attrValue = (d: Data) => {
  const value = decodeHTML(d.input.slice(d.start, d.index))

  // 如果是数字，则转为数字类型（alt除外）
  if (isValidNumber(value) && d.attrName !== 'alt') {
    d.tag!.attrs![d.attrName] = Number(value)

  // 如果是 "true"，则转为布尔值（alt除外）
  } else if (value === 'true' && d.attrName !== 'alt') {
    d.tag!.attrs![d.attrName] = true

  // 如果是 "false"，则转为布尔值（alt除外）
  } else if (value === 'false' && d.attrName !== 'alt') {
    d.tag!.attrs![d.attrName] = false

  } else {
    d.tag!.attrs![d.attrName] = value
  }
}

const elementStart = (d: Data, gt?: boolean) => {
  const parentNode = getParentNode(d)
  let marks: Mark[] = []

  if (d.tag) {
    if (d.config.nodeRule) {
      const node = d.config.nodeRule.find(rule => {
        return rule.type === d.tag!.type && isAttrsInclude(rule.attrs, d.tag!.attrs)
      })

      // 使用自定义数据覆盖原节点，原节点只保留 content 子节点内容，其他 attrs 数据丢弃
      if (node) d.tag = {...node.node}
    }

    if (d.config.markRule) {
      // 匹配出 type 和 attrs 都符合的 mark
      marks = d.config.markRule.filter(rule => {
        return rule.type === d.tag!.type && isAttrsInclude(rule.attrs, d.tag!.attrs)
      }).map(rule => {
        const { type } = rule.mark
        const { attrs } = d.tag!

        // mark 的 type 和 attrs 的 type 属性值一样时，忽略 type 属性
        if (attrs?.type === type) delete attrs.type

        if (attrs && !isEmpty(attrs)) {
          return {type, attrs}
        }

        return {type}
      })
    }

    if (marks.length) {
      d.marks = d.marks.concat(marks)
      d.stack.push(marks)

    } else {
      if (!parentNode.content) parentNode.content = []
      parentNode.content.push(d.tag)
      d.stack.push(d.tag)
    }
  }

  if (gt && d.tag && (SelfClosingTags[d.tag.type] || d.config.selfClose?.includes(d.tag.type))) {
    elementEnd(d)
  }
}

const elementEnd = (d: Data) => {
  if (d.tag) {
    const stack = d.stack.pop()

    if (d.marks.length && Array.isArray(stack)) {
      // d.marks 列表中，移除 stack 中的相关 mark
      d.marks = d.marks.filter(mark => !stack.some(r => mark.type === r.type && isAttrsInclude(mark.attrs, r.attrs)))
    }
  }
}

const elementText = (d: Data) => {
  if (d.index > d.start) {
    const text = decodeHTML(d.input.slice(d.start, d.index))

    const parentNode = getParentNode(d)
    if (parentNode) {
      if (!parentNode.content) parentNode.content = []
      const lastChild = parentNode.content[parentNode.content.length - 1]

      if (lastChild && lastChild.type === 'text' && isMarksEqual(lastChild.marks, d.marks)) {
        lastChild.text += text
      } else if (d.marks.length) {
        // 这里和 tiptap 的 getJSON 保持一致，marks 在 text 之前
        parentNode.content.push({type: 'text', marks: d.marks, text})
      } else {
        parentNode.content.push({type: 'text', text})
      }
    }
  }
}

const getParentNode = (d: Data): Node => {
  for (let i = d.stack.length - 1; i >= 0; i--) {
    const node = d.stack[i]
    if (node && !Array.isArray(node)) {
      return node
    }
  }
  return d.stack[0] as Node // 返回 doc
}

/**
 * 判断 attrs2 是否包含 attrs1
 */
const isAttrsInclude = (attrs1?: Record<string, any>, attrs2?: Record<string, any>): boolean => {
  if (!attrs1) return true
  if (!attrs2) return false

  const keys1 = Object.keys(attrs1)
  const keys2 = Object.keys(attrs2)

  if (keys1.length > keys2.length) return false

  return keys1.every(key => attrs1[key] === attrs2[key])
}

const isAttrsEqual = (attrs1?: Record<string, any>, attrs2?: Record<string, any>): boolean => {
  if (!attrs1 && !attrs2) return true
  if (!attrs1 || !attrs2) return false

  const keys1 = Object.keys(attrs1)
  const keys2 = Object.keys(attrs2)

  if (keys1.length !== keys2.length) return false

  return keys1.every(key => attrs1[key] === attrs2[key])
}

const isMarksEqual = (marks1: Mark[] = [], marks2: Mark[] = []) => {
  if (!marks1.length && !marks2.length) return true
  if (!marks1.length || !marks2.length) return false
  if (marks1.length !== marks2.length) return false

  return marks1.every((mark1, index) => {
    const mark2 = marks2[index]
    return mark1.type === mark2.type && isAttrsEqual(mark1.attrs, mark2.attrs)
  })
}

/**
 * 判断字符串是否为有效数字
 * @eg isValidNumber('338.74')    // true
 * @eg isValidNumber('-338.74')   // true
 * @eg isValidNumber('338')       // true
 * @eg isValidNumber('338.')      // false
 * @eg isValidNumber('.74')       // false
 */
const isValidNumber = (str: string): boolean => {
  return /^-?\d+(\.\d+)?$/.test(str.trim())
}

/**
 * 判断对象是否为空
 * @param obj
 * @eg isEmpty({})         // true
 * @eg isEmpty({a: 1})     // false
 */
const isEmpty = (obj: Record<string, any>): boolean => {
  for (const _ in obj) {
    return false
  }
  return true
}

// setTimeout(() => {
//   const d = parseHTML(`<span type="highlight">高亮</span>`, {
//     markRule: [{
//       type: 'span',
//       attrs: {type: 'highlight'},
//       mark: {type: 'highlight'}
//     }]
//   })

//   console.log(d.state)
//   console.log(d.start, d.index)
//   console.log(d.input.slice(d.start, d.index))
//   console.log(d.tag)
//   console.log(d.marks)
//   console.log(d.stack[d.stack.length - 1])
//   console.log(d.doc)

//   console.log(JSON.stringify(d.doc))
// })


// setTimeout(() => {
//   const d = parseHTML(`<audio><p>墨问西东<br>第二行</p></audio><p></p>`, {
//     selfClose: ['image', 'headBreak'],
//     alias: {
//       p: 'paragraph',
//       br: 'headBreak',
//       img: 'image',
//       'audio > p': 'audioText'
//     },
//     markRule: [{
//       type: 'strong',
//       mark: {type: 'bold'}
//     }, {
//       type: 'span',
//       attrs: {type: 'highlight'},
//       mark: {type: 'highlight'}
//     }]
//   })

//   console.log(d.doc)
// })
