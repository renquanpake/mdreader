package com.mdreader.ui.tag

import android.net.Uri
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.fragment.app.Fragment
import androidx.fragment.app.viewModels
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import com.mdreader.DirEntry
import com.mdreader.TagFileAdapter
import com.mdreader.R
import com.google.android.material.chip.Chip
import com.google.android.material.chip.ChipGroup
import com.mdreader.databinding.FragmentTagPanelBinding
import com.mdreader.utils.MDParser
import com.mdreader.viewmodel.VaultViewModel
import kotlinx.coroutines.launch
import java.io.InputStreamReader

class TagPanelFragment : Fragment() {

    private var _binding: FragmentTagPanelBinding? = null
    private val binding get() = _binding!!

    private val vaultViewModel: VaultViewModel by viewModels(ownerProducer = { requireActivity() })
    private lateinit var fileAdapter: TagFileAdapter

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        _binding = FragmentTagPanelBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        binding.chipGroup.isSingleSelection = true

        // 设置文件列表
        binding.fileList.layoutManager = LinearLayoutManager(requireContext())
        fileAdapter = TagFileAdapter { filePath ->
            openFile(filePath)
        }
        binding.fileList.adapter = fileAdapter

        // 加载所有标签
        loadAllTags()
    }

    private fun loadAllTags() {
        lifecycleScope.launch {
            binding.loadingText.visibility = View.VISIBLE
            binding.chipGroup.visibility = View.GONE
            binding.fileList.visibility = View.GONE

            try {
                // 扫描所有 MD 文件并提取标签
                val tagsWithCount = mutableMapOf<String, Int>()
                val tagsToFileMap = mutableMapOf<String, MutableList<String>>()

                val allFiles = vaultViewModel.getAllFilesAsync()
                for (filePath in allFiles) {
                    try {
                        val content = readMdFileContent(filePath)
                        val parseResult = MDParser.parse(content)
                        for (tag in parseResult.tags) {
                            tagsWithCount[tag] = tagsWithCount.getOrDefault(tag, 0) + 1
                            tagsToFileMap.getOrPut(tag) { mutableListOf() }.add(filePath)
                        }
                    } catch (e: Exception) {
                        // skip unreadable files
                    }
                }

                // 渲染标签芯片
                if (tagsWithCount.isEmpty()) {
                    binding.emptyText.visibility = View.VISIBLE
                    binding.emptyText.text = "暂无标签，在笔记中使用 #标签 语法"
                } else {
                    binding.emptyText.visibility = View.GONE
                    for ((tag, count) in tagsWithCount.toSortedMap()) {
                        val chip = Chip(requireContext()).apply {
                            text = "$tag ($count)"
                            isCheckable = true
                            setOnClickListener {
                                if (isChecked) {
                                    filterByTag(tag, tagsToFileMap[tag] ?: emptyList())
                                } else {
                                    showAllFiles()
                                }
                            }
                        }
                        binding.chipGroup.addView(chip)
                    }
                    binding.chipGroup.visibility = View.VISIBLE
                }

                binding.loadingText.visibility = View.GONE

            } catch (e: Exception) {
                binding.loadingText.visibility = View.GONE
                binding.emptyText.visibility = View.VISIBLE
                binding.emptyText.text = "加载标签失败: ${e.message}"
            }
        }
    }

    private fun filterByTag(tag: String, files: List<String>) {
        binding.emptyText.visibility = View.GONE
        binding.fileList.visibility = View.VISIBLE

        val entries = files.map { path ->
            val uri = Uri.parse(path)
            val name = path.substringAfterLast('/').substringAfterLast('%')
                .let { java.net.URLDecoder.decode(it, "UTF-8") }
            com.mdreader.DirEntry(uri, name, 0, 0, false)
        }
        fileAdapter.submitList(entries)
    }

    private fun showAllFiles() {
        binding.fileList.visibility = View.VISIBLE
        binding.emptyText.visibility = View.GONE

        lifecycleScope.launch {
            val allFiles = vaultViewModel.getAllFilesAsync()
            val entries = allFiles.map { path ->
                val uri = Uri.parse(path)
                val name = path.substringAfterLast('/').substringAfterLast('%')
                    .let { java.net.URLDecoder.decode(it, "UTF-8") }
                com.mdreader.DirEntry(uri, name, 0, 0, false)
            }
            fileAdapter.submitList(entries.sortedBy { it.name.lowercase() })
        }
    }

    private fun readMdFileContent(filePath: String): String {
        return try {
            val uri = Uri.parse(filePath)
            val input = requireContext().contentResolver.openInputStream(uri)
            input?.use { InputStreamReader(it, Charsets.UTF_8).readText() } ?: ""
        } catch (e: Exception) {
            ""
        }
    }

    private fun openFile(filePath: String) {
        val vaultUri = arguments?.getParcelable<android.net.Uri>(ARG_VAULT_URI)
        val fragment = com.mdreader.ui.editor.EditorFragment().apply {
            arguments = Bundle().apply {
                putString(com.mdreader.ui.editor.EditorFragment.ARG_FILE_PATH, filePath)
                putParcelable(com.mdreader.ui.editor.EditorFragment.ARG_VAULT_URI, vaultUri)
            }
        }
        parentFragmentManager.beginTransaction()
            .replace(R.id.container, fragment)
            .addToBackStack(null)
            .commit()
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    companion object {
        const val ARG_VAULT_URI = "arg_vault_uri"
        fun newInstance(vaultUri: android.net.Uri?) = TagPanelFragment().apply {
            arguments = Bundle().apply {
                putParcelable(ARG_VAULT_URI, vaultUri)
            }
        }
    }
}
