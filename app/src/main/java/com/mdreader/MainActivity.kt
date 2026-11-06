package com.mdreader

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.view.Menu
import android.view.MenuItem
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.activity.viewModels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.recyclerview.widget.LinearLayoutManager
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.mdreader.databinding.ActivityMainBinding
import com.mdreader.ui.editor.EditorFragment
import com.mdreader.ui.graph.GraphViewFragment
import com.mdreader.ui.tag.TagPanelFragment
import com.mdreader.viewmodel.VaultViewModel
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

data class DirEntry(
    val uri: Uri,
    val name: String,
    val size: Long,
    val lastModified: Long,
    val isDirectory: Boolean
)

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private var currentDirUri: Uri? = null
    private lateinit var fileAdapter: FileAdapter
    private var vaultUri: Uri? = null

    private val vaultViewModel: VaultViewModel by viewModels()

    private val filePicker = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let { openEditorForUri(it) }
    }

    private val dirPicker = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        uri?.let {
            contentResolver.takePersistableUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            vaultUri = it
            browseDirectory(it)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM)
        setupToolbar()
        setupRecyclerView()
        setupFab()
        observeScanState()

        showEmptyState()
        handleIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        intent?.data?.let { uri ->
            if (uri.scheme == "content") {
                openEditorForUri(uri)
            }
        }
    }

    private fun setupToolbar() {
        setSupportActionBar(binding.toolbar)
        supportActionBar?.title = "MD Reader"
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menuInflater.inflate(R.menu.main_menu, menu)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        return when (item.itemId) {
            R.id.action_open_file -> {
                filePicker.launch(arrayOf("text/markdown", "text/plain", "*/*"))
                true
            }
            R.id.action_open_folder -> {
                dirPicker.launch(null)
                true
            }
            R.id.action_tags -> {
                openTagPanel()
                true
            }
            R.id.action_graph -> {
                openGraphView()
                true
            }
            R.id.action_theme -> {
                toggleTheme()
                true
            }
            R.id.action_scan -> {
                vaultUri?.let { vaultViewModel.startIncrementalScan(it) }
                true
            }
            else -> super.onOptionsItemSelected(item)
        }
    }

    private fun setupRecyclerView() {
        binding.fileList.layoutManager = LinearLayoutManager(this)
        fileAdapter = FileAdapter { entry ->
            if (entry.isDirectory) {
                browseDirectory(entry.uri)
            } else {
                openEditor(entry.uri.toString(), entry.name)
            }
        }
        binding.fileList.adapter = fileAdapter
    }

    private fun setupFab() {
        binding.fabBack.setOnClickListener { onBackPressed() }
    }

    private fun showEmptyState() {
        binding.emptyText.visibility = android.view.View.VISIBLE
        binding.fileList.visibility = android.view.View.GONE
        binding.fabBack.hide()
        supportActionBar?.subtitle = null
        currentDirUri = null
    }

    private fun toggleTheme() {
        val mode = if (AppCompatDelegate.getDefaultNightMode() == AppCompatDelegate.MODE_NIGHT_YES)
            AppCompatDelegate.MODE_NIGHT_NO else AppCompatDelegate.MODE_NIGHT_YES
        AppCompatDelegate.setDefaultNightMode(mode)
    }

    private fun openTagPanel() {
        val fragment = com.mdreader.ui.tag.TagPanelFragment.newInstance(vaultUri)
        supportFragmentManager.beginTransaction()
            .replace(R.id.container, fragment)
            .addToBackStack("tag_panel")
            .commit()
        supportActionBar?.subtitle = "标签面板"
    }

    private fun openGraphView() {
        val fragment = com.mdreader.ui.graph.GraphViewFragment.newInstance(vaultUri)
        supportFragmentManager.beginTransaction()
            .replace(R.id.container, fragment)
            .addToBackStack("graph_view")
            .commit()
        supportActionBar?.subtitle = "知识图谱"
    }

    private fun browseDirectory(uri: Uri) {
        try {
            val docId = DocumentsContract.getTreeDocumentId(uri)
            val displayName = docId.substringAfterLast('%').ifEmpty { docId.substringAfterLast('/') }
                .let { java.net.URLDecoder.decode(it, "UTF-8") }

            currentDirUri = uri
            val children = listDirectoryChildren(uri)
            val allEntries = children.sortedBy { if (it.isDirectory) 0 else 1 }
                .sortedBy { it.name.lowercase() }

            fileAdapter.submitList(allEntries)

            binding.emptyText.visibility = android.view.View.GONE
            binding.fileList.visibility = android.view.View.VISIBLE
            binding.fabBack.show()
            supportActionBar?.subtitle = displayName
        } catch (e: Exception) {
            showError("无法浏览目录: ${e.message}")
        }
    }

    private fun listDirectoryChildren(treeUri: Uri): List<DirEntry> {
        val entries = mutableListOf<DirEntry>()
        val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(
            treeUri, DocumentsContract.getTreeDocumentId(treeUri)
        )

        contentResolver.query(childrenUri, null, null, null, null)?.use { cursor ->
            val idIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            val sizeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
            val mimeTypeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)

            if (idIdx == -1 || nameIdx == -1 || mimeTypeIdx == -1) return entries

            while (cursor.moveToNext()) {
                val docId = cursor.getString(idIdx)
                val name = cursor.getString(nameIdx)
                val size = if (sizeIdx == -1) 0L else cursor.getLong(sizeIdx)
                val mimeType = cursor.getString(mimeTypeIdx)
                val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                val isDirectory = mimeType == DocumentsContract.Document.MIME_TYPE_DIR

                entries.add(DirEntry(docUri, name, size, 0, isDirectory))
            }
        }

        return entries
    }

    private fun openEditorForUri(uri: Uri) {
        openEditor(uri.toString(), uri.lastPathSegment?.substringAfterLast('/') ?: "untitled.md")
    }

    private fun openEditor(filePath: String, fileName: String) {
        binding.browseView.visibility = android.view.View.GONE
        supportActionBar?.subtitle = fileName
        binding.fabBack.show()

        val fragment = EditorFragment().apply {
            arguments = Bundle().apply {
                putString(EditorFragment.ARG_FILE_PATH, filePath)
                putParcelable(EditorFragment.ARG_VAULT_URI, vaultUri)
            }
        }
        supportFragmentManager.beginTransaction()
            .add(R.id.container, fragment, "editor")
            .addToBackStack("editor")
            .commit()
    }

    private fun observeScanState() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                vaultViewModel.scanState.collectLatest { state ->
                    when (state) {
                        is VaultViewModel.ScanState.Scanning -> {
                            supportActionBar?.subtitle = "扫描中..."
                        }
                        is VaultViewModel.ScanState.Success -> {
                            supportActionBar?.subtitle = "扫描完成: ${state.fileCount} 个文件"
                        }
                        is VaultViewModel.ScanState.Error -> {
                            showError(state.msg)
                        }
                        else -> {}
                    }
                }
            }
        }
    }

    private fun showError(msg: String) {
        MaterialAlertDialogBuilder(this)
            .setTitle("错误")
            .setMessage(msg)
            .setPositiveButton("确定", null)
            .show()
    }

    override fun onBackPressed() {
        val fm = supportFragmentManager
        if (fm.backStackEntryCount > 0) {
            fm.popBackStack()
            if (fm.backStackEntryCount == 0) {
                binding.browseView.visibility = android.view.View.VISIBLE
                supportActionBar?.subtitle = currentDirUri?.let { getDirDisplayName(it) }
                    ?: run { binding.fabBack.hide(); null }
            }
        } else if (currentDirUri != null) {
            showEmptyState()
        } else {
            super.onBackPressed()
        }
    }

    private fun getDirDisplayName(uri: Uri): String? {
        val docId = DocumentsContract.getTreeDocumentId(uri)
        return docId.substringAfterLast('%').ifEmpty { docId.substringAfterLast('/') }
            .let { java.net.URLDecoder.decode(it, "UTF-8") }
    }
}
