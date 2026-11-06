package com.mdreader.ui.graph

import android.graphics.Color
import android.os.Bundle
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.fragment.app.Fragment
import androidx.fragment.app.viewModels
import androidx.lifecycle.lifecycleScope
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.mdreader.R
import com.mdreader.databinding.FragmentGraphViewBinding
import com.mdreader.viewmodel.VaultViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.URLDecoder

class GraphViewFragment : Fragment() {

    private var _binding: FragmentGraphViewBinding? = null
    private val binding get() = _binding!!

    private val vaultViewModel: VaultViewModel by viewModels(ownerProducer = { requireActivity() })

    override fun onCreateView(inflater: LayoutInflater, container: ViewGroup?, savedInstanceState: Bundle?): View {
        _binding = FragmentGraphViewBinding.inflate(inflater, container, false)
        return binding.root
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        loadGraph()
    }

    private fun loadGraph() {
        lifecycleScope.launch {
            binding.progressBar.visibility = View.VISIBLE
            binding.canvasView.visibility = View.GONE

            try {
                val (fileNodes, linkEdges) = withContext(Dispatchers.IO) {
                    val filePaths = vaultViewModel.linkIndexDao.getAllFilePaths()
                    val links = vaultViewModel.linkIndexDao.getAllLinks()

                    val nodeIdToName = mutableMapOf<String, String>()
                    for (path in filePaths) {
                        val name = path.substringAfterLast('/').substringAfterLast('%')
                            .let { URLDecoder.decode(it, "UTF-8") }
                        nodeIdToName[path] = name
                    }

                    val nodes = filePaths.mapIndexed { index, path ->
                        val name = nodeIdToName[path] ?: path
                        val hue = (index * 137) % 360
                        GraphCanvasView.Node(
                            id = path,
                            x = 0f, y = 0f,
                            radius = 25f,
                            color = Color.HSVToColor(floatArrayOf(hue.toFloat(), 0.6f, 0.9f)),
                            label = name.ifBlank { "未知" }
                        )
                    }

                    val edges = links.mapNotNull { link ->
                        val fromNode = nodeIdToName[link.sourcePath]
                        val toNode = nodeIdToName[link.targetPath]
                        if (fromNode != null && toNode != null) link else null
                    }

                    nodes to edges
                }

                val nodeMap = mutableMapOf<String, GraphCanvasView.Node>()
                for (node in fileNodes) {
                    nodeMap[node.id] = node
                }

                val edgeList = mutableListOf<GraphCanvasView.Edge>()
                for (link in linkEdges) {
                    val fromNode = nodeMap[link.sourcePath] ?: continue
                    val toNode = nodeMap[link.targetPath] ?: continue
                    edgeList.add(GraphCanvasView.Edge(fromNode, toNode))
                }

                binding.canvasView.nodes = fileNodes
                binding.canvasView.edges = edgeList
                binding.canvasView.visibility = View.VISIBLE

                // 力导向布局
                binding.canvasView.applyForceDirectedLayout(iterations = 80)

                // 点击节点跳转
                binding.canvasView.setOnTouchListener { _, event ->
                    if (event.action == MotionEvent.ACTION_DOWN) {
                        for (node in fileNodes) {
                            val dx = event.x - node.x
                            val dy = event.y - node.y
                            if (dx * dx + dy * dy <= node.radius * node.radius) {
                                navigateToNode(node)
                                return@setOnTouchListener true
                            }
                        }
                    }
                    false
                }

            } catch (e: Exception) {
                binding.emptyText.visibility = View.VISIBLE
                binding.emptyText.text = "加载图谱失败: ${e.message}"
            } finally {
                binding.progressBar.visibility = View.GONE
            }
        }
    }

    private fun navigateToNode(node: GraphCanvasView.Node) {
        MaterialAlertDialogBuilder(requireContext())
            .setTitle(node.label)
            .setMessage("打开笔记: ${node.label}")
            .setPositiveButton("打开") { _, _ ->
                val fragment = com.mdreader.ui.editor.EditorFragment().apply {
                    arguments = Bundle().apply {
                        putString(com.mdreader.ui.editor.EditorFragment.ARG_FILE_PATH, node.id)
                        putParcelable(com.mdreader.ui.editor.EditorFragment.ARG_VAULT_URI,
                            arguments?.getParcelable("arg_vault_uri"))
                    }
                }
                parentFragmentManager.beginTransaction()
                    .replace(R.id.container, fragment)
                    .addToBackStack(null)
                    .commit()
            }
            .setNegativeButton("关闭", null)
            .show()
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }

    companion object {
        const val ARG_VAULT_URI = "arg_vault_uri"
        fun newInstance(vaultUri: android.net.Uri?) = GraphViewFragment().apply {
            arguments = Bundle().apply {
                putParcelable(ARG_VAULT_URI, vaultUri)
            }
        }
    }
}
