package com.mdreader.utils

import java.net.URLEncoder
import java.util.regex.Pattern

object MDParser {
    private val YAML_REGEX = Pattern.compile("^---\\s*(.*?)\\s*---\\s*", Pattern.DOTALL)
    private val WIKI_LINK_REGEX = Pattern.compile("(?<!\\\\)\\[\\[([^|\\]]+)(?:\\|([^\\]]+))?\\]\\]")
    private val TAG_REGEX = Pattern.compile("(?<!\\\\)#([\\w\\u4e00-\\u9fa5-/]+)")
    private val EMBED_LINK_REGEX = Pattern.compile("(?<!\\\\)!\\[\\[([^\\]]+)\\]\\]")
    // 块ID链接：[[target#^block-id]] 或 [[target^block-id]]
    private val BLOCK_LINK_REGEX = Pattern.compile("(?<!\\\\)\\[\\[([^\\]^|]+)(?:#(\\^?[\\w\\u4e00-\\u9fa5-]+))?(?:\\|([^\\]]+))?\\]\\]")
    // 块引用标记：^block-id 单独一行
    private val BLOCK_REF_REGEX = Pattern.compile("^\\^(\\^?[\\w\\u4e00-\\u9fa5-]+)\\s*$")
    // 标题块：^block-id 紧跟在标题后面
    private val HEADING_BLOCK_REGEX = Pattern.compile("^(#{1,6}\\s+.+?)\\s+(\\^\\^?[\\w\\u4e00-\\u9fa5-]+)\\s*$")

    data class MDParseResult(
        val yamlMap: Map<String, String>,
        val wikiLinks: List<WikiLink>,
        val blockLinks: List<BlockLink>,
        val tags: List<String>,
        val embedLinks: List<String>,
        val blocks: Map<String, String> // blockId -> content (heading line)
    )

    data class WikiLink(
        val linkTarget: String,
        val linkText: String
    )

    data class BlockLink(
        val linkTarget: String,
        val blockId: String?,
        val linkText: String
    )

    /**
     * 核心解析方法：将MD完整文本解析为结构化数据
     */
    fun parse(fullText: String): MDParseResult {
        val yamlMap = parseYAML(fullText)
        val content = removeYAML(fullText)
        val wikiLinks = parseWikiLinks(content)
        val blockLinks = parseBlockLinks(content)
        val tags = parseTags(content)
        val embedLinks = parseEmbedLinks(content)
        val blocks = parseBlocks(content)
        return MDParseResult(yamlMap, wikiLinks, blockLinks, tags, embedLinks, blocks)
    }

    /**
     * 解析YAML frontmatter
     */
    private fun parseYAML(fullText: String): Map<String, String> {
        val yamlMap = mutableMapOf<String, String>()
        val matcher = YAML_REGEX.matcher(fullText)
        if (matcher.find()) {
            val yamlContent = matcher.group(1) ?: return yamlMap
            val lines = yamlContent.split("\n")
            for (line in lines) {
                val kv = line.split(":", limit = 2)
                if (kv.size == 2) {
                    yamlMap[kv[0].trim()] = kv[1].trim()
                }
            }
        }
        return yamlMap
    }

    fun removeYAML(fullText: String): String {
        return YAML_REGEX.matcher(fullText).replaceAll("")
    }

    /**
     * 解析内部双链 [[链接]]
     */
    fun parseWikiLinks(content: String): List<WikiLink> {
        val links = mutableListOf<WikiLink>()
        val matcher = WIKI_LINK_REGEX.matcher(content)
        while (matcher.find()) {
            val target = matcher.group(1)?.trim() ?: continue
            val text = matcher.group(2)?.trim() ?: target
            links.add(WikiLink(target, text))
        }
        return links
    }

    /**
     * 解析块级链接 [[target#^blockId]]
     */
    fun parseBlockLinks(content: String): List<BlockLink> {
        val links = mutableListOf<BlockLink>()
        val matcher = BLOCK_LINK_REGEX.matcher(content)
        while (matcher.find()) {
            val target = matcher.group(1)?.trim() ?: continue
            val blockId = matcher.group(2) // #^blockId 中的 ^blockId 部分
            val text = matcher.group(3)?.trim() ?: target
            links.add(BlockLink(target, blockId, text))
        }
        return links
    }

    /**
     * 解析标签 #tag
     */
    private fun parseTags(content: String): List<String> {
        val tags = mutableListOf<String>()
        val matcher = TAG_REGEX.matcher(content)
        while (matcher.find()) {
            tags.add(matcher.group(1) ?: continue)
        }
        return tags
    }

    /**
     * 解析嵌入链接 ![[嵌入文件]]
     */
    private fun parseEmbedLinks(content: String): List<String> {
        val embeds = mutableListOf<String>()
        val matcher = EMBED_LINK_REGEX.matcher(content)
        while (matcher.find()) {
            embeds.add(matcher.group(1)?.trim() ?: continue)
        }
        return embeds
    }

    /**
     * 解析块引用标记（标题后的 ^blockId），返回 blockId -> heading 映射
     */
    fun parseBlocks(content: String): Map<String, String> {
        val blocks = mutableMapOf<String, String>()
        val lines = content.lines()
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val hm = HEADING_BLOCK_REGEX.matcher(line)
            if (hm.find()) {
                val heading = hm.group(1)?.trim() ?: ""
                val blockId = hm.group(2) ?: ""
                if (blockId.isNotEmpty()) {
                    blocks[blockId] = heading
                }
            }
            i++
        }
        return blocks
    }

    /**
     * 将 MD 内容转为 HTML，替换双链和块链接为可点击链接
     */
    fun stripYamlAndRenderLinks(mdContent: String): String {
        val content = removeYAML(mdContent)
        val links = parseWikiLinks(content)
        val blockLinks = parseBlockLinks(content)
        var result = content

        // 替换普通双链
        for (link in links) {
            val href = "wikilink://navigate?target=${URLEncoder.encode(link.linkTarget, "UTF-8")}"
            result = result.replace("[[${link.linkTarget}]]", "<a href=\"$href\">${link.linkText}</a>")
        }

        // 替换块链接
        for (link in blockLinks) {
            val blockParam = link.blockId?.let { "&block=$it" } ?: ""
            val href = "wikilink://navigate?target=${URLEncoder.encode(link.linkTarget, "UTF-8")}$blockParam"
            val original = "[[${link.linkTarget}${if (link.blockId != null) "#${link.blockId}" else ""}]" +
                           (if (link.linkText != link.linkTarget) "|${link.linkText}" else "") +
                           "]]"
            result = result.replace(original, "<a href=\"$href\">${link.linkText}</a>")
        }

        return result
    }

    /**
     * 将嵌入链接 ![[file]] 替换为 WebView 可渲染的占位符
     */
    fun renderEmbedLinks(mdContent: String, currentFilePath: String): String {
        val content = removeYAML(mdContent)
        val embedLinks = parseEmbedLinks(content)
        var result = content
        for (embedTarget in embedLinks) {
            val placeholder = "<div class=\"embed-placeholder\" data-embed-target=\"${URLEncoder.encode(embedTarget, "UTF-8")}\">⬡ 嵌入: $embedTarget</div>"
            result = result.replace("![[${embedTarget}]]", placeholder)
        }
        return result
    }
}
