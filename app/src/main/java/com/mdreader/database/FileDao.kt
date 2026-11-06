package com.mdreader.database

import androidx.room.*

@Dao
interface FileDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertOrUpdateFile(file: FileEntity)

    @Query("SELECT * FROM file_table WHERE filePath = :path")
    suspend fun getFileByPath(path: String): FileEntity?

    @Query("SELECT * FROM file_table")
    suspend fun getAllFiles(): List<FileEntity>

    @Query("DELETE FROM file_table WHERE filePath NOT IN (:existPaths)")
    suspend fun deleteNotExistFiles(existPaths: List<String>)
}
