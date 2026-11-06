package com.mdreader.database

import androidx.room.*

@Dao
interface LinkIndexDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertLinks(links: List<LinkIndexEntity>)

    @Query("DELETE FROM link_index_table WHERE sourcePath = :sourcePath")
    suspend fun deleteLinksBySource(sourcePath: String)

    @Query("SELECT * FROM link_index_table WHERE targetPath = :currentPath")
    suspend fun getBackLinks(currentPath: String): List<LinkIndexEntity>

    @Query("SELECT * FROM link_index_table WHERE sourcePath = :sourcePath")
    suspend fun getOutgoingLinks(sourcePath: String): List<LinkIndexEntity>

    @Transaction
    suspend fun updateFileLinks(sourcePath: String, newLinks: List<LinkIndexEntity>) {
        deleteLinksBySource(sourcePath)
        insertLinks(newLinks)
    }

    // 标签查询：根据标签名获取所有包含该标签的文件路径
    @Query("""
        SELECT DISTINCT f.filePath 
        FROM file_table f
        INNER JOIN link_index_table l ON f.filePath = l.sourcePath
        WHERE l.linkText = :tagName OR f.fileName = :tagName
    """)
    suspend fun getFilesByTag(tagName: String): List<String>

    // 获取所有文件路径（用于图谱节点）
    @Query("SELECT filePath FROM file_table")
    suspend fun getAllFilePaths(): List<String>

    // 获取所有链接关系（用于图谱边）
    @Query("SELECT sourcePath, targetPath, blockId FROM link_index_table")
    suspend fun getAllLinks(): List<LinkEdge>

    data class LinkEdge(
        val sourcePath: String,
        val targetPath: String,
        val blockId: String?
    )
}
