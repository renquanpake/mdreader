package com.mdreader.ui.editor

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.fragment.app.Fragment
import androidx.fragment.app.viewModels
import com.mdreader.MainActivity
import com.mdreader.R
import com.mdreader.databinding.FragmentEditorBinding
import com.mdreader.utils.MDParser
import com.mdreader.viewmodel.VaultViewModel
import java.io.InputStreamReader
import org.json.JSONObject

class EditorFragment : Fragment() {

    private var _binding: FragmentEditorBinding? = null
    private val binding get() = _binding!!

    private val vaultViewModel: VaultViewModel by viewModels(ownerProducer = { requireActivity() })
    private var currentFilePath: String? = null
    private var isEditMode = false
    private var vaultUri: Uri? = null
    private var webViewReady = false
    private var currentTags: List<String> = emptyList()
    private var currentBlocks: Map<String, String> = emptyMap()

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        _binding = FragmentEditorBinding.inflate(inflater, container, false)
        return binding.root
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        currentFilePath = arguments?.getString(ARG_FILE_PATH)
        vaultUri = arguments?.getParcelable(ARG_VAULT_URI)

        // 初始化 WebView
        initWebView()

        // 按钮事件
        binding.btnToggleMode.setOnClickListener {
            isEditMode = !isEditMode
            switchMode()
        }

        binding.btnSave.setOnClickListener {
            saveFileContent()
        }

        // 加载文件
        loadFileContent()

        // 默认进入预览模式
        switchMode()
    }

    private fun initWebView() {
        binding.webView.settings.javaScriptEnabled = true
        binding.webView.settings.allowFileAccess = true
        binding.webView.settings.domStorageEnabled = true
        binding.webView.settings.loadWithOverviewMode = true
        binding.webView.settings.useWideViewPort = true
        binding.webView.settings.cacheMode = WebSettings.LOAD_DEFAULT

        // 支持图片缩放
        binding.webView.settings.displayZoomControls = false
        binding.webView.settings.builtInZoomControls = true

        binding.webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                webViewReady = true
                if (!isEditMode) {
                    renderPreview()
                }
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: android.webkit.WebResourceRequest?): Boolean {
                val url = request?.url.toString()
                when {
                    // 拦截内部双链跳转
                    url.startsWith("wikilink://") -> {
                        val target = Uri.parse(url).getQueryParameter("target") ?: return false
                        val block = Uri.parse(url).getQueryParameter("block")
                        navigateToWikiLink(target, block)
                        return true
                    }
                    // 拦截嵌入文件链接
                    url.startsWith("embed://") -> {
                        val embedTarget = Uri.parse(url).getQueryParameter("target") ?: return false
                        loadEmbeddedFile(embedTarget)
                        return true
                    }
                    // 拦截图片/媒体文件
                    url.startsWith("content://") || url.startsWith("file://") -> {
                        openMedia(url)
                        return true
                    }
                }
                return super.shouldOverrideUrlLoading(view, request)
            }
        }

        // 预加载渲染页面
        binding.webView.loadUrl("file:///android_asset/render.html")
    }

    private fun switchMode() {
        if (isEditMode) {
            binding.etSource.visibility = View.VISIBLE
            binding.webView.visibility = View.GONE
            binding.btnToggleMode.text = "预览"
            val actBar = (requireActivity() as? androidx.appcompat.app.AppCompatActivity)?.supportActionBar
            actBar?.subtitle = currentFileName()
        } else {
            binding.etSource.visibility = View.GONE
            binding.webView.visibility = View.VISIBLE
            binding.btnToggleMode.text = "编辑"
            if (webViewReady) {
                renderPreview()
            }
        }
    }

    private fun currentFileName(): String {
        return currentFilePath?.substringAfterLast('/')?.substringAfterLast('%')
            ?.let { java.net.URLDecoder.decode(it, "UTF-8") } ?: "笔记"
    }

    private fun loadFileContent() {
        currentFilePath?.let { path ->
            try {
                val uri = Uri.parse(path)
                val input = requireContext().contentResolver.openInputStream(uri)
                val content = input?.use { InputStreamReader(it, Charsets.UTF_8).readText() } ?: ""
                binding.etSource.setText(content)

                // 解析标签和块引用
                val parseResult = MDParser.parse(content)
                currentTags = parseResult.tags
                currentBlocks = parseResult.blocks

                // 如果有标签，更新 ActionBar subtitle 显示标签数
                if (currentTags.isNotEmpty()) {
                    val actBar = (requireActivity() as? androidx.appcompat.app.AppCompatActivity)?.supportActionBar
                    actBar?.subtitle = "${currentFileName()} · ${currentTags.size} 个标签"
                }
            } catch (e: Exception) {
                binding.etSource.setText("无法加载文件: ${e.message}")
            }
        }
    }

    private fun renderPreview() {
        val mdContent = binding.etSource.text.toString()

        // 1. 移除 YAML，替换双链为可点击链接
        val processed = MDParser.stripYamlAndRenderLinks(mdContent)

        // 2. 替换嵌入链接 ![[file]] 为占位符（带点击跳转）
        val embedProcessed = renderEmbedLinksHTML(processed)

        // 3. 转义后传给 WebView
        val escaped = JSONObject.quote(embedProcessed)
        binding.webView.evaluateJavascript("render($escaped)", null)
    }

    /**
     * 将嵌入链接 ![[file]] 替换为可点击的 HTML 占位符
     */
    private fun renderEmbedLinksHTML(content: String): String {
        val regex = java.util.regex.Pattern.compile("(?<!\\\\)!\\[\\[([^\\]]+)\\]\\]")
        val sb = StringBuilder()
        var lastEnd = 0
        val matcher = regex.matcher(content)

        while (matcher.find()) {
            val target = matcher.group(1)?.trim() ?: continue
            // 添加前面的文本
            sb.append(content.substring(lastEnd, matcher.start()))
            // 添加嵌入占位符
            val encodedTarget = java.net.URLEncoder.encode(target, "UTF-8")
            sb.append("<div class=\"embed-link\" data-embed=\"")
            sb.append(encodedTarget)
            sb.append("\" onclick=\"window.location.href='embed://?target=")
            sb.append(encodedTarget)
            sb.append("'\">📎 [[")
            sb.append(target)
            sb.append("]]</div>")
            lastEnd = matcher.end()
        }
        sb.append(content.substring(lastEnd))
        return sb.toString()
    }

    /**
     * 保存文件内容
     */
    private fun saveFileContent() {
        currentFilePath?.let { path ->
            try {
                val uri = Uri.parse(path)
                val content = binding.etSource.text.toString()
                requireContext().contentResolver.openOutputStream(uri, "rwt")?.use { os ->
                    os.write(content.toByteArray(Charsets.UTF_8))
                }
                // 保存后重新解析标签和块
                val parseResult = MDParser.parse(content)
                currentTags = parseResult.tags
                currentBlocks = parseResult.blocks
                // 触发增量扫描更新索引
                vaultUri?.let { vaultViewModel.startIncrementalScan(it) }
                // 显示保存成功提示
                android.widget.Toast.makeText(requireContext(), "已保存", android.widget.Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
                android.widget.Toast.makeText(requireContext(), "保存失败: ${e.message}", android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }

    /**
     * 导航到 wiki 链接（支持块级跳转）
     */
    private fun navigateToWikiLink(target: String, blockId: String?) {
        val targetPath = if (target.endsWith(".md")) target else "$target.md"
        currentFilePath?.let { current ->
            val parentDir = current.substringBeforeLast("/", "")
            val resolvedPath = if (parentDir.isEmpty()) targetPath else "$parentDir/$targetPath"

            val fragment = EditorFragment().apply {
                arguments = Bundle().apply {
                    putString(ARG_FILE_PATH, resolvedPath)
                    putParcelable(ARG_VAULT_URI, vaultUri)
                    if (blockId != null) putString(ARG_BLOCK_ID, blockId)
                }
            }
            parentFragmentManager.beginTransaction()
                .replace(R.id.container, fragment)
                .addToBackStack(null)
                .commit()
        }
    }

    /**
     * 加载嵌入文件
     */
    private fun loadEmbeddedFile(embedTarget: String) {
        val targetPath = if (embedTarget.endsWith(".md")) embedTarget else "$embedTarget.md"
        currentFilePath?.let { current ->
            val parentDir = current.substringBeforeLast("/", "")
            val resolvedPath = if (parentDir.isEmpty()) targetPath else "$parentDir/$targetPath"

            val fragment = EditorFragment().apply {
                arguments = Bundle().apply {
                    putString(ARG_FILE_PATH, resolvedPath)
                    putParcelable(ARG_VAULT_URI, vaultUri)
                    putBoolean(ARG_IS_EMBEDDED, true)
                }
            }
            parentFragmentManager.beginTransaction()
                .replace(R.id.container, fragment)
                .addToBackStack(null)
                .commit()
        }
    }

    /**
     * 打开媒体文件（图片/视频/音频）
     */
    private fun openMedia(url: String) {
        try {
            val uri = Uri.parse(url)
            val mimeType = requireContext().contentResolver.getType(uri)
            if (mimeType?.startsWith("image/") == true ||
                mimeType?.startsWith("video/") == true ||
                mimeType?.startsWith("audio/") == true) {
                // 用 WebView 直接加载媒体
                binding.webView.loadUrl(url)
            }
        } catch (e: Exception) {
            // 忽略媒体加载失败
        }
    }

    /**
     * 滚动到指定块
     */
    private fun scrollToBlock(blockId: String) {
        if (currentBlocks.containsKey(blockId)) {
            // 在 WebView 中查找并高亮对应块
            val js = """
                (function() {
                    var headings = document.querySelectorAll('h1, h2, h3, h4, h5, h6');
                    for (var h of headings) {
                        if (h.textContent.trim() === '${currentBlocks[blockId]}') {
                            h.scrollIntoView({behavior: 'smooth', block: 'center'});
                            h.style.background = '#ffff00';
                            setTimeout(function() { h.style.background = ''; }, 3000);
                            return;
                        }
                    }
                })();
            """.trimIndent()
            binding.webView.evaluateJavascript(js, null)
        }
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    companion object {
        const val ARG_FILE_PATH = "arg_file_path"
        const val ARG_VAULT_URI = "arg_vault_uri"
        const val ARG_BLOCK_ID = "arg_block_id"
        const val ARG_IS_EMBEDDED = "arg_is_embedded"
    }
}
