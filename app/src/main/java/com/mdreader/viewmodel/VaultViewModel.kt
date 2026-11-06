package com.mdreader.viewmodel

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.mdreader.database.FileEntity
import com.mdreader.database.LinkIndexEntity
import com.mdreader.database.MDatabase
import com.mdreader.utils.MDParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.InputStreamReader
import kotlinx.coroutines.async
import kotlinx.coroutines.supervisorScope
import kotlin.math.min

class VaultViewModel(application: Application) : AndroidViewModel(application) {
    private val database = MDatabase.getDatabase(application)
    private val fileDao = database.fileDao()
    val linkIndexDao = database.linkIndexDao()

    private val _scanState = MutableStateFlow<ScanState>(ScanState.Idle)
    val scanState: StateFlow<ScanState> = _scanState

    private val _backLinks = MutableStateFlow<List<LinkIndexEntity>>(emptyList())
    val backLinks: StateFlow<List<LinkIndexEntity>> = _backLinks

    private val _outgoingLinks = MutableStateFlow<List<LinkIndexEntity>>(emptyList())
    val outgoingLinks: StateFlow<List<LinkIndexEntity>> = _outgoingLinks

    sealed class ScanState {
        object Idle : ScanState()
        object Scanning : ScanState()
        data class Success(val fileCount: Int) : ScanState()
        data class Error(val msg: String) : ScanState()
    }

    fun startIncrementalScan(vaultUri: Uri) {
        viewModelScope.launch {
            _scanState.value = ScanState.Scanning
            try {
                val diskFiles = scanMdFiles(vaultUri)
                val diskPaths = diskFiles.map { it.first }
                val diskFileMap = diskFiles.associate { it.first to it.second }

                val dbFiles = fileDao.getAllFiles()
                val dbFileMap = dbFiles.associateBy { it.filePath }

                // 找出需要更新的文件
                val changedFiles = diskFileMap.filter { (path, info) ->
                    val dbFile = dbFileMap[path]
                    dbFile == null || dbFile.modifyTime != info.modifyTime || dbFile.fileSize != info.fileSize
                }

                if (changedFiles.isEmpty()) {
                    fileDao.deleteNotExistFiles(diskPaths)
                    _scanState.value = ScanState.Success(diskFiles.size)
                    return@launch
                }

                // 并行读取文件内容（IO 密集型）
                val contents = supervisorScope {
                    changedFiles.keys.map { path ->
                        async(Dispatchers.IO) {
                            path to readMdFileContent(vaultUri, path)
                        }
                    }.associate { it.await() }
                }

                // 并发解析 MD（CPU 密集型，用默认调度器）
                val parsedResults = supervisorScope {
                    contents.entries.map { (path, content) ->
                        async(Dispatchers.Default) {
                            path to MDParser.parse(content)
                        }
                    }.associate { it.await() }
                }

                // 串行写入数据库
                for ((path, parseResult) in parsedResults) {
                    val info = diskFileMap[path]!!
                    fileDao.insertOrUpdateFile(
                        FileEntity(
                            filePath = path,
                            fileName = info.fileName,
                            modifyTime = info.modifyTime,
                            fileSize = info.fileSize
                        )
                    )

                    val newLinks = parseResult.wikiLinks.map { wikiLink ->
                        LinkIndexEntity(
                            sourcePath = path,
                            targetPath = "${wikiLink.linkTarget}.md",
                            linkText = wikiLink.linkText
                        )
                    }
                    linkIndexDao.updateFileLinks(path, newLinks)
                }

                fileDao.deleteNotExistFiles(diskPaths)
                _scanState.value = ScanState.Success(diskFiles.size)
            } catch (e: Exception) {
                _scanState.value = ScanState.Error(e.message ?: "扫描失败")
            }
        }
    }

    fun loadBackLinks(filePath: String) {
        viewModelScope.launch {
            _backLinks.value = linkIndexDao.getBackLinks(filePath)
        }
    }

    fun loadOutgoingLinks(filePath: String) {
        viewModelScope.launch {
            _outgoingLinks.value = linkIndexDao.getOutgoingLinks(filePath)
        }
    }


    suspend fun getAllFilesAsync(): List<String> {
        return withContext(Dispatchers.IO) {
            fileDao.getAllFiles().map { it.filePath }
        }
    }

    private suspend fun scanMdFiles(vaultUri: Uri): List<Pair<String, MdFileInfo>> = withContext(Dispatchers.IO) {
        val results = mutableListOf<Pair<String, MdFileInfo>>()
        val childrenUri = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(
            vaultUri, android.provider.DocumentsContract.getTreeDocumentId(vaultUri)
        )
        scanRecursive(vaultUri, childrenUri, results)
        return@withContext results
    }

    private fun scanRecursive(
        treeUri: Uri,
        dirUri: Uri,
        results: MutableList<Pair<String, MdFileInfo>>
    ) {
        val resolver = getApplication<Application>().contentResolver
        resolver.query(dirUri, null, null, null, null)?.use { cursor ->
            val idIdx = cursor.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID)
            val nameIdx = cursor.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME)
            val sizeIdx = cursor.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_SIZE)
            val mimeIdx = cursor.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_MIME_TYPE)
            val dateIdx = cursor.getColumnIndex(android.provider.DocumentsContract.Document.COLUMN_LAST_MODIFIED)

            if (idIdx == -1 || nameIdx == -1 || mimeIdx == -1) return@use

            while (cursor.moveToNext()) {
                val docId = cursor.getString(idIdx)
                val name = cursor.getString(nameIdx)
                val mime = cursor.getString(mimeIdx)
                val size = if (sizeIdx == -1) 0L else cursor.getLong(sizeIdx)
                val mtime = if (dateIdx == -1) 0L else cursor.getLong(dateIdx)

                val docUri = android.provider.DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)

                if (mime == android.provider.DocumentsContract.Document.MIME_TYPE_DIR) {
                    val childrenUri = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId)
                    scanRecursive(treeUri, childrenUri, results)
                } else if (name.endsWith(".md", true)) {
                    results.add(docUri.toString() to MdFileInfo(name, mtime, size))
                }
            }
        }
    }

    private suspend fun readMdFileContent(vaultUri: Uri, filePath: String): String = withContext(Dispatchers.IO) {
        try {
            val uri = Uri.parse(filePath)
            val resolver = getApplication<Application>().contentResolver
            val input = resolver.openInputStream(uri)
            input?.use { InputStreamReader(it, Charsets.UTF_8).readText() } ?: ""
        } catch (e: Exception) {
            ""
        }
    }

    data class MdFileInfo(
        val fileName: String,
        val modifyTime: Long,
        val fileSize: Long
    )
}
